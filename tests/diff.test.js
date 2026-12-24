import test from "node:test";
import assert from "node:assert/strict";
import { buildArchiveDiff } from "../diff.js";
import { attachmentKey } from "../model.js";
import { applyArchiveResults } from "../state.js";
import {
    annotate,
    archiveSelected,
    attachment,
    documentNode,
    fileNode,
    folderNode,
    otherNode,
    planFor,
    stateFromTree,
} from "./helpers.js";

test("first scan marks every archiveable item as new and skips other nodes", () => {
    const tree = annotate([
        fileNode("f1"),
        otherNode("l1", "Zoom"),
        documentNode("d1", { attachments: [attachment("a.pdf", "a")] }),
    ]);
    const diff = buildArchiveDiff(tree, null);
    assert.equal(diff.states.get("f1").status, "added");
    assert.equal(diff.states.get("d1").status, "added");
    assert.equal(diff.states.has("l1"), false);
    assert.deepEqual(diff.summary, {
        added: 2,
        modified: 0,
        moved: 0,
        unchanged: 0,
        removed: 0,
    });
});

test("a fully synced tree is unchanged", () => {
    const tree = annotate([
        folderNode("week1", "Week 1", [
            fileNode("f1", { title: "Lecture" }),
            documentNode("d1", { title: "Notes", attachments: [attachment("a.pdf", "a")] }),
        ]),
    ]);
    const state = stateFromTree(tree);
    const diff = buildArchiveDiff(tree, state);
    for (const node of [tree[0], tree[0].children[0], tree[0].children[1]]) {
        assert.equal(diff.states.get(node.id).status, "unchanged");
    }
    assert.equal(diff.summary.removed, 0);
});

test("renaming a folder marks the folder and descendants as moved, not modified", () => {
    const oldTree = annotate([
        folderNode("week1", "Week 1", [fileNode("f1", { modified: 500 })]),
    ]);
    const state = stateFromTree(oldTree);
    const newTree = annotate([
        folderNode("week1", "Week 2", [fileNode("f1", { modified: 500 })]),
    ]);
    const diff = buildArchiveDiff(newTree, state);
    assert.equal(diff.states.get("week1").status, "moved");
    assert.equal(diff.states.get("f1").status, "moved");
});

test("a changed version or file name marks a file modified", () => {
    const tree = annotate([fileNode("f1", { modified: 500, fileName: "a.pdf" })]);
    const state = stateFromTree(tree);
    assert.equal(
        buildArchiveDiff(annotate([fileNode("f1", { modified: 501, fileName: "a.pdf" })]), state)
            .states.get("f1").status,
        "modified",
    );
    assert.equal(
        buildArchiveDiff(annotate([fileNode("f1", { modified: 500, fileName: "b.pdf" })]), state)
            .states.get("f1").status,
        "modified",
    );
});

test("removed items are reported but never generate delete ops", () => {
    const oldTree = annotate([fileNode("f1"), fileNode("f2")]);
    const state = stateFromTree(oldTree);
    const newTree = annotate([fileNode("f1")]);
    const diff = buildArchiveDiff(newTree, state);
    assert.deepEqual(
        diff.removed.map((item) => item.id),
        ["f2"],
    );
    assert.equal(diff.summary.removed, 1);
});

test("removing an attachment needs no download and cannot create a download loop", () => {
    const oldTree = annotate([
        documentNode("d1", {
            modified: 100,
            attachments: [attachment("A.pdf", "a"), attachment("B.pdf", "b")],
        }),
    ]);
    const first = archiveSelected(oldTree, null);
    assert.ok(first.plan.some((op) => op.type === "write-file"));
    assert.equal(buildArchiveDiff(oldTree, first.nextState).states.get("d1").status, "unchanged");

    const newTree = annotate([
        documentNode("d1", {
            modified: 200,
            attachments: [attachment("A.pdf", "a")],
        }),
    ]);
    const diff = buildArchiveDiff(newTree, first.nextState);
    assert.equal(diff.states.get("d1").status, "unchanged");
    assert.deepEqual(diff.states.get("d1").removedFiles, ["b"]);
    assert.deepEqual(diff.states.get("d1").changedFiles, []);
    const second = planFor(newTree, first.nextState);
    assert.equal(second.keys.size, 0);
    assert.equal(second.plan.length, 0);
});

test("a document text edit (modifiedDate only) does not flag every attachment", () => {
    const oldTree = annotate([
        documentNode("d1", {
            modified: 100,
            attachments: [attachment("A.pdf", "a"), attachment("B.pdf", "b")],
        }),
    ]);
    const state = stateFromTree(oldTree);
    const newTree = annotate([
        documentNode("d1", {
            modified: 101,
            attachments: [attachment("A.pdf", "a"), attachment("B.pdf", "b")],
        }),
    ]);
    const diff = buildArchiveDiff(newTree, state);
    assert.equal(diff.states.get("d1").status, "unchanged");
    assert.deepEqual(diff.states.get("d1").changedFiles, []);

    // Once a file link itself changes (new xid / upload), that attachment is
    // the only one selected for download.
    const changed = annotate([
        documentNode("d1", {
            modified: 102,
            attachments: [attachment("A.pdf", "a"), attachment("B.pdf", "b2")],
        }),
    ]);
    const changedDiff = buildArchiveDiff(changed, state);
    assert.equal(changedDiff.states.get("d1").status, "modified");
    assert.deepEqual(changedDiff.states.get("d1").changedFiles, ["b2"]);
    const changedPlan = planFor(changed, state);
    assert.deepEqual(changedPlan.keys, new Set([attachmentKey("d1", "b2")]));
    assert.deepEqual(
        changedPlan.plan.filter((op) => op.type === "write-file").map((op) => op.fileKey),
        ["b2"],
    );
});

test("REGRESSION: partially archiving one attachment cannot advance an untouched attachment", () => {
    const oldTree = annotate([
        documentNode("d1", {
            modified: 100,
            attachments: [attachment("A.pdf", "a"), attachment("B.pdf", "b")],
        }),
    ]);
    const first = archiveSelected(oldTree, null);
    assert.equal(
        buildArchiveDiff(oldTree, first.nextState).states.get("d1").status,
        "unchanged",
    );

    const newTree = annotate([
        documentNode("d1", {
            modified: 100,
            attachments: [attachment("A.pdf", "a"), attachment("B-new.pdf", "b")],
        }),
    ]);
    const selectedOnlyA = new Set([attachmentKey("d1", "a")]);
    const partial = archiveSelected(newTree, first.nextState, selectedOnlyA);
    assert.deepEqual(
        partial.plan.filter((op) => op.type === "write-file").map((op) => op.fileKey),
        ["a"],
    );
    assert.equal(
        partial.nextState.items.d1.files.b.diskName,
        "B.pdf",
        "the untouched B receipt must stay at its old name",
    );
    assert.equal(buildArchiveDiff(newTree, partial.nextState).states.get("d1").status, "modified");

    const selectedOnlyB = new Set([attachmentKey("d1", "b")]);
    const partialB = archiveSelected(newTree, partial.nextState, selectedOnlyB);
    assert.equal(
        partialB.nextState.items.d1.files.b.diskName,
        "B-new.pdf",
    );
    assert.equal(buildArchiveDiff(newTree, partialB.nextState).states.get("d1").status, "unchanged");
});

test("REGRESSION: attachments without xid use distinct URL-derived keys", () => {
    const htmlKeys = [
        {
            key: "/bbcswebdav/pid-1-dt-content-rid-11_1/a.pdf",
            xid: "",
            fileName: "a.pdf",
            mimeType: "application/pdf",
            size: null,
            url: "/bbcswebdav/pid-1-dt-content-rid-11_1/a.pdf",
            urlKey: "/bbcswebdav/pid-1-dt-content-rid-11_1/a.pdf",
        },
        {
            key: "/bbcswebdav/pid-2-dt-content-rid-22_1/b.pdf",
            xid: "",
            fileName: "b.pdf",
            mimeType: "application/pdf",
            size: null,
            url: "/bbcswebdav/pid-2-dt-content-rid-22_1/b.pdf",
            urlKey: "/bbcswebdav/pid-2-dt-content-rid-22_1/b.pdf",
        },
    ];
    const tree = annotate([documentNode("d1", { attachments: htmlKeys })]);
    const first = archiveSelected(tree, null);
    assert.equal(new Set(first.keys).size, 2);
    assert.equal(buildArchiveDiff(tree, first.nextState).states.get("d1").status, "unchanged");
    assert.equal(Object.keys(first.nextState.items.d1.files).length, 2);
});

test("a moved document is moved; a changed attachment is modified", () => {
    const oldTree = annotate([
        folderNode("week1", "Week 1", [
            documentNode("d1", { attachments: [attachment("a.pdf", "a")] }),
        ]),
    ]);
    const state = stateFromTree(oldTree);
    const movedTree = annotate([
        folderNode("week1", "Week 2", [
            documentNode("d1", { attachments: [attachment("a.pdf", "a")] }),
        ]),
    ]);
    const moved = buildArchiveDiff(movedTree, state);
    assert.equal(moved.states.get("d1").status, "moved");
    assert.equal(moved.states.get("week1").status, "moved");

    const changedTree = annotate([
        folderNode("week1", "Week 1", [
            documentNode("d1", {
                attachments: [attachment("a.pdf", "a"), attachment("b.pdf", "b")],
            }),
        ]),
    ]);
    const changed = buildArchiveDiff(changedTree, state);
    assert.equal(changed.states.get("d1").status, "modified");
    assert.deepEqual(changed.states.get("d1").changedFiles, ["b"]);
});

test("a failed document scan is disabled and not treated as modified", () => {
    const oldTree = annotate([
        documentNode("d1", { attachments: [attachment("a.pdf", "a")] }),
    ]);
    const state = stateFromTree(oldTree);
    const failedTree = annotate([documentNode("d1", { scanFailed: true })]);
    const diff = buildArchiveDiff(failedTree, state);
    assert.equal(diff.states.get("d1").status, "unchanged");
    assert.equal(diff.states.get("d1").scanFailed, true);
    const { keys, plan } = planFor(failedTree, state);
    assert.equal(keys.size, 0);
    assert.equal(plan.length, 0);
});

test("an empty document is not repeatedly reported as new", () => {
    const tree = annotate([documentNode("d1", { attachments: [] })]);
    const diff = buildArchiveDiff(tree, null);
    assert.equal(diff.states.get("d1").status, "unchanged");
    assert.equal(diff.states.get("d1").noFiles, true);
});
