import test from "node:test";
import assert from "node:assert/strict";
import { buildArchiveDiff } from "../diff.js";
import { attachmentKey } from "../model.js";
import {
    applyArchiveResults,
    createEmptyState,
    normalizeCourseState,
    STATE_VERSION,
} from "../state.js";
import {
    annotate,
    archiveSelected,
    attachment,
    documentNode,
    fileNode,
    folderNode,
    planFor,
} from "./helpers.js";

test("normalize rejects states from the old schema", () => {
    assert.equal(normalizeCourseState(null), null);
    assert.equal(normalizeCourseState({ head: {} }), null);
    assert.equal(normalizeCourseState({ schemaVersion: STATE_VERSION, items: [] }), null);
    const state = createEmptyState("dir");
    assert.deepEqual(normalizeCourseState(state), state);
});

test("succeeded write ops create receipts and failed ones do not", () => {
    const tree = annotate([
        documentNode("d1", {
            attachments: [attachment("a.pdf", "a"), attachment("b.pdf", "b")],
        }),
    ]);
    const state = createEmptyState("course");
    const { plan } = planFor(tree, state, new Set(["d1", attachmentKey("d1", "a"), attachmentKey("d1", "b")]));
    const results = plan.map((op) => ({
        type: op.type,
        contentId: op.contentId,
        fileKey: op.fileKey || "",
        status: op.type === "write-file" && op.fileKey === "b" ? "failed" : "succeeded",
        path: op.path,
    }));
    const next = applyArchiveResults({ state, tree, plan, results });
    assert.deepEqual(Object.keys(next.items.d1.files), ["a"]);
    const diff = buildArchiveDiff(tree, next);
    assert.equal(diff.states.get("d1").status, "modified");
    assert.deepEqual(diff.states.get("d1").changedFiles, ["b"]);
});

test("failed folder ensure-dir does not advance the folder record", () => {
    const tree = annotate([folderNode("w", "Week", [fileNode("f1")])]);
    const state = createEmptyState();
    const plan = planFor(tree, state, new Set(["f1"])).plan;
    const results = plan.map((op) => ({
        type: op.type,
        contentId: op.contentId,
        fileKey: op.fileKey || "",
        status: op.type === "ensure-dir" ? "failed" : "succeeded",
        path: op.path || op.to,
    }));
    const next = applyArchiveResults({ state, tree, plan, results });
    assert.equal(next.items.w, undefined);
    assert.ok(next.items.f1);
});

test("applyArchiveResults requires plan and results to be aligned", () => {
    const state = createEmptyState();
    assert.throws(
        () => applyArchiveResults({ state, tree: [], plan: [{}], results: [] }),
        /aligned/i,
    );
});

test("archive flow reaches unchanged and a second archive is empty", () => {
    const tree = annotate([
        folderNode("w", "Week", [
            fileNode("f1"),
            documentNode("d1", { attachments: [attachment("a.pdf", "a")] }),
        ]),
    ]);
    const first = archiveSelected(tree, null);
    assert.equal(buildArchiveDiff(tree, first.nextState).summary.added, 0);
    assert.equal(buildArchiveDiff(tree, first.nextState).summary.modified, 0);
    assert.equal(buildArchiveDiff(tree, first.nextState).summary.moved, 0);
    const second = planFor(tree, first.nextState);
    assert.equal(second.plan.length, 0);
});

test("state survives JSON serialisation", () => {
    const tree = annotate([fileNode("f1")]);
    const first = archiveSelected(tree, null);
    const clone = JSON.parse(JSON.stringify(first.nextState));
    assert.deepEqual(normalizeCourseState(clone), first.nextState);
    assert.equal(buildArchiveDiff(tree, clone).states.get("f1").status, "unchanged");
});
