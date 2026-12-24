import test from "node:test";
import assert from "node:assert/strict";
import { normalizeCourseState, restoreStateFromArchiveRoot } from "../state.js";
import { annotate, fileNode, stateFromTree } from "./helpers.js";
import { FakeDirHandle } from "./fake-fs.js";

async function writeTextFile(directory, name, text) {
    const handle = await directory.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    await writable.write(text);
    await writable.close();
}

async function seedCourse(root, directoryName, courseId, stateJson) {
    const course = await root.getDirectoryHandle(directoryName, { create: true });
    const bb = await course.getDirectoryHandle(".bb", { create: true });
    await writeTextFile(bb, "course.json", JSON.stringify({ courseId, title: "T" }));
    if (stateJson !== undefined) await writeTextFile(bb, "state.json", stateJson);
    return course;
}

test("restores a course state from .bb/state.json by courseId", async () => {
    const root = new FakeDirHandle("ArchiveRoot");
    const tree = annotate([fileNode("f1")]);
    const state = { ...stateFromTree(tree), directoryName: "old-name" };
    await seedCourse(root, "2026R1 CSCI2100B (286907_1)", "_286907_1", JSON.stringify(state));
    await seedCourse(root, "Some other course", "_other_1", JSON.stringify({ schemaVersion: 2, items: {} }));

    const restored = await restoreStateFromArchiveRoot(root, "_286907_1");
    assert.ok(restored);
    assert.equal(restored.directoryName, "2026R1 CSCI2100B (286907_1)");
    assert.deepEqual(restored.items, state.items);
    assert.deepEqual(normalizeCourseState(restored), restored);
});

test("returns null when no course matches or state is missing/invalid", async () => {
    const root = new FakeDirHandle("ArchiveRoot");
    await seedCourse(root, "A", "_a_1", JSON.stringify(stateFromTree(annotate([fileNode("f1")]))));
    assert.equal(await restoreStateFromArchiveRoot(root, "_missing_1"), null);

    await seedCourse(root, "Bad", "_bad_1", "{not json");
    assert.equal(await restoreStateFromArchiveRoot(root, "_bad_1"), null);

    await seedCourse(root, "NoState", "_nostate_1", undefined);
    assert.equal(await restoreStateFromArchiveRoot(root, "_nostate_1"), null);

    // Old schema / arbitrary JSON must not be accepted as a new state.
    await seedCourse(root, "Old", "_old_1", JSON.stringify({ head: {} }));
    assert.equal(await restoreStateFromArchiveRoot(root, "_old_1"), null);
});

test("handles a missing root or no entries gracefully", async () => {
    assert.equal(await restoreStateFromArchiveRoot(null, "_a_1"), null);
    const root = new FakeDirHandle("empty");
    assert.equal(await restoreStateFromArchiveRoot(root, "_a_1"), null);
});
