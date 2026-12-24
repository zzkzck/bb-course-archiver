import test from "node:test";
import assert from "node:assert/strict";
import { archiveCourse } from "../runner.js";
import { buildArchiveDiff } from "../diff.js";
import { applyArchiveResults } from "../state.js";
import {
    annotate,
    attachment,
    documentNode,
    fileNode,
    folderNode,
    planFor,
    stateFromTree,
} from "./helpers.js";
import { FakeDirHandle } from "./fake-fs.js";

function installFetch() {
    const original = globalThis.fetch;
    globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        headers: { get: () => "application/octet-stream" },
        blob: async () => new Blob(["data"]),
    });
    return () => {
        globalThis.fetch = original;
    };
}

test("archiveCourse writes files, returns ordered results and advances state", async () => {
    const restore = installFetch();
    try {
        const root = new FakeDirHandle("root");
        const tree = annotate([
            folderNode("w", "Week", [
                fileNode("f1", { fileName: "lecture.pdf", size: null }),
                documentNode("d1", {
                    title: "Notes",
                    attachments: [attachment("notes.pdf", "a")],
                }),
            ]),
        ]);
        const { plan } = planFor(tree, null);
        const report = await archiveCourse({
            archiveRootHandle: root,
            directoryName: "TestCourse",
            snapshot: { course: { courseId: "c1", title: "T", url: "u" } },
            plan,
        });
        assert.equal(report.status, "completed");
        assert.equal(report.summary.failedOpCount, 0);
        assert.equal(report.summary.downloadedFileCount, 2);
        assert.equal(report.summary.directoryCount, 2);
        assert.equal(report.results.length, plan.length);
        assert.ok(report.results.every((result, index) => result.contentId === plan[index].contentId));

        const course = root.children.get("TestCourse");
        assert.ok(course);
        assert.ok(course.children.get(".bb").children.get("course.json"));
        assert.ok(course.fileAt(["Week", "lecture.pdf"]));
        assert.ok(course.fileAt(["Week", "Notes", "notes.pdf"]));

        const state = applyArchiveResults({
            state: null,
            tree,
            plan,
            results: report.results,
        });
        assert.equal(buildArchiveDiff(tree, state).summary.added, 0);
        assert.equal(buildArchiveDiff(tree, state).summary.modified, 0);
    } finally {
        restore();
    }
});

test("a failed rename falls back to downloading at the new path", async () => {
    const restore = installFetch();
    try {
        const root = new FakeDirHandle("root");
        const oldTree = annotate([folderNode("w", "Week 1", [fileNode("f1", { size: null })])]);
        const state = stateFromTree(oldTree);
        // The old local file is intentionally absent from this new root.
        const newTree = annotate([folderNode("w", "Week 2", [fileNode("f1", { size: null })])]);
        const { plan } = planFor(newTree, state);
        assert.ok(plan.some((op) => op.type === "rename"));

        const report = await archiveCourse({
            archiveRootHandle: root,
            directoryName: "TestCourse",
            snapshot: { course: { courseId: "c1", title: "T", url: "u" } },
            plan,
        });
        assert.equal(report.summary.failedOpCount, 0);
        assert.equal(report.summary.renamedCount, 0);
        assert.equal(report.summary.downloadedFileCount, 1);
        assert.equal(report.summary.fallbackDownloadCount, 1);
        const course = root.children.get("TestCourse");
        assert.ok(course.fileAt(["Week 2", "f1.pdf"]));

        const next = applyArchiveResults({ state, tree: newTree, plan, results: report.results });
        assert.equal(buildArchiveDiff(newTree, next).states.get("f1").status, "unchanged");
    } finally {
        restore();
    }
});

test("rename cycles are re-downloaded instead of moving over each other", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => ({
        ok: true,
        status: 200,
        headers: { get: () => "application/octet-stream" },
        blob: async () => new Blob([`BODY:${url}`]),
    });
    try {
        const root = new FakeDirHandle("root");
        const course = await root.getDirectoryHandle("TestCourse", { create: true });
        const xDir = await course.getDirectoryHandle("X", { create: true });
        const yDir = await course.getDirectoryHandle("Y", { create: true });
        (await xDir.getFileHandle("lec.pdf", { create: true })).content = "OLD-X";
        (await yDir.getFileHandle("lec.pdf", { create: true })).content = "OLD-Y";

        const plan = [
            {
                type: "rename",
                contentId: "f1",
                fileKey: "x",
                from: ["X", "lec.pdf"],
                to: ["Y", "lec.pdf"],
                url: "/file-for-f1.pdf",
                fileName: "lec.pdf",
                expectedSize: null,
            },
            {
                type: "rename",
                contentId: "f2",
                fileKey: "y",
                from: ["Y", "lec.pdf"],
                to: ["X", "lec.pdf"],
                url: "/file-for-f2.pdf",
                fileName: "lec.pdf",
                expectedSize: null,
            },
        ];
        const report = await archiveCourse({
            archiveRootHandle: root,
            directoryName: "TestCourse",
            snapshot: { course: { courseId: "c1", title: "T", url: "u" } },
            plan,
        });
        assert.equal(report.summary.failedOpCount, 0);
        assert.equal(report.summary.renamedCount, 0);
        assert.equal(report.summary.fallbackDownloadCount, 2);
        assert.equal(report.results[0].type, "write-file");
        assert.equal(report.results[1].type, "write-file");
        assert.match(course.fileAt(["Y", "lec.pdf"]).content, /file-for-f1/);
        assert.match(course.fileAt(["X", "lec.pdf"]).content, /file-for-f2/);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("a forced rewrite of an unchanged file succeeds", async () => {
    const restore = installFetch();
    try {
        const root = new FakeDirHandle("root");
        const tree = annotate([fileNode("f1", { size: null })]);
        const state = stateFromTree(tree);
        const { plan } = planFor(tree, state, new Set(["f1"]));
        assert.equal(plan.filter((op) => op.type === "write-file").length, 1);
        const report = await archiveCourse({
            archiveRootHandle: root,
            directoryName: "TestCourse",
            snapshot: { course: { courseId: "c1", title: "T", url: "u" } },
            plan,
        });
        assert.equal(report.summary.downloadedFileCount, 1);
        assert.equal(report.summary.failedOpCount, 0);
    } finally {
        restore();
    }
});
