import test from "node:test";
import assert from "node:assert/strict";
import {
    annotateTree,
    canonicalUrlPath,
    indexTree,
    makeFileKey,
    versionsEqual,
} from "../model.js";
import {
    annotate,
    attachment,
    documentNode,
    fileNode,
    folderNode,
    stateFromTree,
} from "./helpers.js";

test("annotateTree derives paths from titles/fileName and makes siblings unique", () => {
    const tree = annotate([
        folderNode("w", "Week 1", [
            fileNode("f1", { title: "Lecture 1", fileName: "lecture.pdf" }),
            fileNode("f2", { title: "Lecture 1", fileName: "lecture.pdf", key: "xid-other_1" }),
        ]),
    ]);
    const folder = tree[0];
    assert.deepEqual(folder.path, ["Week 1"]);
    assert.deepEqual(folder.children[0].path, ["Week 1", "lecture.pdf"]);
    assert.equal(folder.children[0].file.diskName, "lecture.pdf");
    assert.notEqual(
        folder.children[1].path.join("/").toLowerCase(),
        folder.children[0].path.join("/").toLowerCase(),
    );
    assert.ok(folder.children[1].path.join("/").endsWith(".pdf"));
});

test("document attachments are unique within the document", () => {
    const tree = annotate([
        documentNode("d1", {
            title: "Notes",
            attachments: [attachment("a.pdf", "a"), attachment("A.pdf", "b")],
        }),
    ]);
    const names = tree[0].attachments.map((item) => item.diskName);
    assert.equal(new Set(names.map((name) => name.toLowerCase())).size, 2);
    assert.deepEqual(tree[0].path, ["Notes"]);
});

test("a removed file's old path is reserved, so a new item cannot overwrite it", () => {
    const oldTree = annotate([fileNode("old", { title: "Lecture", fileName: "lecture.pdf" })]);
    const oldState = stateFromTree(oldTree);
    const newTree = annotate(
        [fileNode("new", { title: "Lecture", fileName: "lecture.pdf", key: "xid-new_1" })],
        oldState,
    );
    assert.notEqual(newTree[0].path.join("/"), "lecture.pdf");
    assert.notEqual(newTree[0].path.join("/"), oldTree[0].path.join("/"));
    assert.ok(newTree[0].path.join("/").endsWith(".pdf"));
});

test("the same file keeps its path when annotated against its own state", () => {
    const tree = annotate([fileNode("f1", { fileName: "lecture.pdf" })]);
    const state = stateFromTree(tree);
    const again = annotate([fileNode("f1", { fileName: "lecture.pdf" })], state);
    assert.deepEqual(again[0].path, tree[0].path);
});

test("a moved file can use a new path when its destination is free", () => {
    const tree = annotate([folderNode("w", "Week 1", [fileNode("f1")])]);
    const state = stateFromTree(tree);
    const moved = annotate([folderNode("w", "Week 2", [fileNode("f1")])], state);
    assert.deepEqual(moved[0].children[0].path, ["Week 2", "f1.pdf"]);
});

test("a moved file landing on another retained file's path is suffixed", () => {
    const oldTree = annotate([
        folderNode("w", "Week 1", [
            fileNode("f1", { fileName: "week2.pdf" }),
            fileNode("f2", { fileName: "other.pdf" }),
        ]),
    ]);
    const state = stateFromTree(oldTree);
    // Move f2 to Week 2 but give it the same file name f1 would have there.
    const moved = annotate(
        [
            folderNode("w", "Week 1", [
                fileNode("f1", { fileName: "lecture.pdf" }),
                fileNode("f2", { fileName: "lecture.pdf", key: "xid-other_1" }),
            ]),
        ],
        state,
    );
    const paths = moved[0].children.map((node) => node.path.join("/"));
    assert.equal(new Set(paths.map((value) => value.toLowerCase())).size, 2);
});

test("version equality treats null-ish uniformly and compares numbers/strings", () => {
    assert.equal(versionsEqual(null, undefined), true);
    assert.equal(versionsEqual("", 0), true);
    assert.equal(versionsEqual(1000, "1000"), true);
    assert.equal(versionsEqual(1000, 1001), false);
});

test("file keys fall back from empty xid to canonical URL paths", () => {
    assert.equal(makeFileKey({ xid: "xid-1_1", url: "/x" }), "xid-1_1");
    assert.equal(
        makeFileKey({ xid: "", url: "/bbcswebdav/pid-1-dt-content-rid-2_1/a.pdf?x=1" }),
        "/bbcswebdav/pid-1-dt-content-rid-2_1/a.pdf",
    );
    assert.equal(makeFileKey({ xid: "", url: "", fallback: "item" }), "item");
    assert.equal(canonicalUrlPath("https://blackboard.cuhk.edu.hk/bbcswebdav/a.pdf?q=1"), "/bbcswebdav/a.pdf");
});

test("indexTree indexes every nested node by content id", () => {
    const tree = annotate([folderNode("w", "W", [fileNode("f1")])]);
    const index = indexTree(tree);
    assert.equal(index.get("w").kind, "folder");
    assert.equal(index.get("f1").kind, "file");
});
