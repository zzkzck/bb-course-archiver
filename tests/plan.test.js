import test from "node:test";
import assert from "node:assert/strict";
import { attachmentKey, canonicalUrlPath } from "../model.js";
import { collectSelectableKeys } from "../plan.js";
import { getNodeSelectionState } from "../tree-view.js";
import {
    annotate,
    attachment,
    documentNode,
    fileNode,
    folderNode,
    stateFromTree,
    planFor,
    archiveSelected,
} from "./helpers.js";

test("selectChangedKeys selects leaf keys only (files, attachments, empty folders)", () => {
    const tree = annotate([
        folderNode("week1", "Week 1", [
            fileNode("f1"),
            documentNode("d1", {
                attachments: [attachment("a.pdf", "a"), attachment("b.pdf", "b")],
            }),
        ]),
    ]);
    const { keys } = planFor(tree, null);
    assert.deepEqual(
        [...keys].sort(),
        ["f1", attachmentKey("d1", "a"), attachmentKey("d1", "b")].sort(),
    );
});

test("the document checkbox is checked when all its attachments are selected", () => {
    const tree = annotate([
        documentNode("d1", {
            attachments: [attachment("a.pdf", "a"), attachment("b.pdf", "b")],
        }),
    ]);
    const doc = tree[0];
    const keys = collectSelectableKeys(doc);
    assert.deepEqual(keys, [attachmentKey("d1", "a"), attachmentKey("d1", "b")]);

    const selected = new Set(keys);
    assert.deepEqual(getNodeSelectionState(doc, selected), {
        checked: true,
        indeterminate: false,
    });
    selected.delete(attachmentKey("d1", "b"));
    assert.deepEqual(getNodeSelectionState(doc, selected), {
        checked: false,
        indeterminate: true,
    });
    selected.add(attachmentKey("d1", "b"));
    assert.deepEqual(getNodeSelectionState(doc, selected), {
        checked: true,
        indeterminate: false,
    });
});

test("unchecking the last child clears the folder checkbox completely", () => {
    const tree = annotate([folderNode("week1", "Week 1", [fileNode("f1")])]);
    const folder = tree[0];
    assert.deepEqual(collectSelectableKeys(folder), ["f1"]);
    const selected = new Set(["f1"]);
    assert.deepEqual(getNodeSelectionState(folder, selected), {
        checked: true,
        indeterminate: false,
    });
    selected.clear();
    assert.deepEqual(getNodeSelectionState(folder, selected), {
        checked: false,
        indeterminate: false,
    });
});

test("an empty folder is still selectable as its own leaf key", () => {
    const tree = annotate([folderNode("empty", "Empty folder", [])]);
    assert.deepEqual(collectSelectableKeys(tree[0]), ["empty"]);
    const plan = planFor(tree, null, new Set(["empty"])).plan;
    assert.deepEqual(plan, [{ type: "ensure-dir", contentId: "empty", path: ["Empty folder"] }]);
});

test("first archive creates directories before writes and includes paths", () => {
    const tree = annotate([
        folderNode("week1", "Week 1", [
            fileNode("f1", { fileName: "lecture.pdf" }),
            documentNode("d1", {
                title: "Notes",
                attachments: [attachment("notes.pdf", "a")],
            }),
        ]),
    ]);
    const { diff, keys, plan } = planFor(tree, null);
    assert.equal(diff.summary.added, 3);
    const ensure = plan.filter((op) => op.type === "ensure-dir");
    assert.deepEqual(
        ensure.map((op) => op.path.join("/")).sort(),
        ["Week 1", "Week 1/Notes"].sort(),
    );
    assert.equal(plan[0].type, "ensure-dir");
    assert.equal(plan[plan.length - 1].type, "write-file");
    assert.equal(keys.size, 2);

    const writeOp = plan.find((op) => op.type === "write-file" && op.contentId === "d1");
    assert.deepEqual(writeOp.path, ["Week 1", "Notes", "notes.pdf"]);
    assert.equal(writeOp.url, "/bbcswebdav/pid-a-dt-content-rid-1_1/xid-a_1");
    assert.equal(writeOp.expectedSize, null);
});

test("a moved file becomes a rename from the old receipt path to the new path", () => {
    const oldTree = annotate([folderNode("w1", "Week 1", [fileNode("f1", { modified: 500 })])]);
    const state = stateFromTree(oldTree);
    const newTree = annotate([folderNode("w1", "Week 2", [fileNode("f1", { modified: 500 })])]);
    const { diff, plan } = planFor(newTree, state);
    assert.equal(diff.states.get("f1").status, "moved");
    const rename = plan.find((op) => op.contentId === "f1" && op.type !== "ensure-dir");
    assert.ok(rename);
    assert.equal(rename.type, "rename");
    assert.deepEqual(rename.from, ["Week 1", "f1.pdf"]);
    assert.deepEqual(rename.to, ["Week 2", "f1.pdf"]);
});

test("a moved document renames only chosen attachments", () => {
    const oldTree = annotate([
        folderNode("w1", "Week 1", [
            documentNode("d1", {
                attachments: [attachment("a.pdf", "a"), attachment("b.pdf", "b")],
            }),
        ]),
    ]);
    const state = stateFromTree(oldTree);
    const newTree = annotate([
        folderNode("w1", "Week 2", [
            documentNode("d1", {
                attachments: [attachment("a.pdf", "a"), attachment("b.pdf", "b")],
            }),
        ]),
    ]);
    const onlyA = new Set([attachmentKey("d1", "a")]);
    const { diff, plan } = planFor(newTree, state, onlyA);
    assert.equal(diff.states.get("d1").status, "moved");
    const renames = plan.filter((op) => op.type === "rename");
    assert.equal(renames.length, 1);
    assert.equal(renames[0].fileKey, "a");
    assert.deepEqual(renames[0].from, ["Week 1", "d1", "a.pdf"]);
    assert.deepEqual(renames[0].to, ["Week 2", "d1", "a.pdf"]);
});

test("a modified document with the document checkbox writes all current attachments", () => {
    const oldTree = annotate([
        documentNode("d1", { attachments: [attachment("a.pdf", "a")], modified: 100 }),
    ]);
    const state = stateFromTree(oldTree);
    const newTree = annotate([
        documentNode("d1", {
            attachments: [attachment("a.pdf", "a"), attachment("b.pdf", "b")],
            modified: 200,
        }),
    ]);
    const { plan } = planFor(newTree, state, new Set(["d1", attachmentKey("d1", "a"), attachmentKey("d1", "b")]));
    const writes = plan.filter((op) => op.type === "write-file").map((op) => op.fileKey).sort();
    assert.deepEqual(writes, ["a", "b"]);
});

test("choosing an unchanged file explicitly produces a write op", () => {
    const tree = annotate([fileNode("f1")]);
    const state = stateFromTree(tree);
    assert.equal(planFor(tree, state).plan.length, 0);
    const { plan } = planFor(tree, state, new Set(["f1"]));
    assert.equal(plan.filter((op) => op.type === "write-file").length, 1);
});

test("partial attachment selection only writes the selected attachment", () => {
    const tree = annotate([
        documentNode("d1", {
            attachments: [attachment("a.pdf", "a"), attachment("b.pdf", "b")],
        }),
    ]);
    const state = null;
    const { plan } = planFor(tree, state, new Set([attachmentKey("d1", "b")]));
    const writes = plan.filter((op) => op.type === "write-file");
    assert.equal(writes.length, 1);
    assert.equal(writes[0].fileKey, "b");

    const { nextState } = archiveSelected(tree, state, new Set([attachmentKey("d1", "b")]));
    assert.deepEqual(Object.keys(nextState.items.d1.files), ["b"]);
});

test("a folder selected only via a descendant still gets ensure-dir", () => {
    const tree = annotate([
        folderNode("week1", "Week 1", [fileNode("f1")]),
        fileNode("f2"),
    ]);
    const state = stateFromTree(annotate([folderNode("week1", "Week 1", [fileNode("f1")]), fileNode("f2")]));
    // f1 unchanged, f2 unchanged; select only f1 explicitly.
    const { plan } = planFor(tree, state, new Set(["f1"]));
    assert.ok(plan.some((op) => op.type === "ensure-dir" && op.contentId === "week1"));
    assert.ok(plan.some((op) => op.type === "write-file" && op.contentId === "f1"));
});

test("plan summary counts writes, renames and directories without deletes", () => {
    const tree = annotate([
        folderNode("w", "Week", [
            fileNode("f1"),
            documentNode("d1", { attachments: [attachment("a.pdf", "a")] }),
        ]),
    ]);
    const { plan } = planFor(tree, null);
    const summary = {
        write: plan.filter((op) => op.type === "write-file").length,
        rename: plan.filter((op) => op.type === "rename").length,
        delete: plan.filter((op) => op.type === "delete").length,
    };
    assert.equal(summary.write, 2);
    assert.equal(summary.rename, 0);
    assert.equal(summary.delete, 0);
});
