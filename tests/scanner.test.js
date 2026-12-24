import test from "node:test";
import assert from "node:assert/strict";
import { SNAPSHOT_VERSION, scanCourse } from "../scanner.js";
import { buildArchiveDiff } from "../diff.js";
import { annotateTree } from "../model.js";
import { buildArchivePlan, selectChangedKeys } from "../plan.js";
import { applyArchiveResults, createEmptyState } from "../state.js";

const ORIGIN = "https://blackboard.cuhk.edu.hk";
const COURSE_URL = `${ORIGIN}/ultra/courses/_c_1/outline`;

function jsonResponse(payload, status = 200) {
    return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

function fixture({ docModified = 5000, detailFails = false, displayName = "notes.pdf" } = {}) {
    const root = [
        {
            id: "_page_1",
            parentId: "ROOT",
            title: "Week 1",
            position: 0,
            modifiedDate: 5000,
            contentHandler: "resource/x-bb-folder",
            contentDetail: { "resource/x-bb-folder": { isBbPage: true, isFolder: true } },
        },
        {
            id: "_file_1",
            parentId: "ROOT",
            title: "Lecture",
            position: 1,
            modifiedDate: 4000,
            contentHandler: "resource/x-bb-file",
            contentDetail: {
                "resource/x-bb-file": {
                    fileAssociationMode: "EMBED",
                    file: {
                        fileName: "lecture.pdf",
                        mimeType: "application/pdf",
                        permanentUrl: "/bbcswebdav/pid-1-dt-content-rid-2_1/xid-2_1",
                        fileSize: 909,
                        xid: "xid-2_1",
                    },
                },
            },
        },
        {
            id: "_link_1",
            parentId: "ROOT",
            title: "Zoom",
            position: 2,
            modifiedDate: 4000,
            contentHandler: "resource/x-bb-externallink",
            contentDetail: { "resource/x-bb-externallink": { url: "https://zoom.us/x" } },
        },
    ];
    const pageChildren = [
        {
            id: "_doc_1",
            parentId: "_page_1",
            title: "ultraDocumentBody",
            position: 0,
            modifiedDate: docModified,
            contentHandler: "resource/x-bb-document",
        },
    ];
    const detail = {
        modifiedDate: docModified,
        body: {
            rawText: `<a data-bbfile="{&quot;displayName&quot;:&quot;${displayName}&quot;,&quot;mimeType&quot;:&quot;application/pdf&quot;}" href="/bbcswebdav/pid-5-dt-content-rid-6_1/xid-6_1?x=1">notes</a>`,
            displayText: "",
        },
    };
    return { root, pageChildren, detail, detailFails };
}

function installFixture(fx) {
    const calls = [];
    globalThis.window = { location: { origin: ORIGIN, href: COURSE_URL } };
    globalThis.document = {
        title: "Content | 2026R1 Data Structures (CSCI2100B-ESTR2102B)",
    };
    globalThis.fetch = async (rawUrl) => {
        const url = new URL(rawUrl);
        calls.push(rawUrl);
        if (url.pathname.endsWith("/contents/ROOT/children")) {
            return jsonResponse({ results: fx.root, paging: { nextPage: "" } });
        }
        if (url.pathname.endsWith("/contents/_page_1/children")) {
            return jsonResponse({ results: fx.pageChildren, paging: { nextPage: "" } });
        }
        if (url.pathname.endsWith("/contents/_doc_1")) {
            if (fx.detailFails) return jsonResponse({}, 500);
            return jsonResponse(fx.detail);
        }
        throw new Error(`Unexpected URL in fake Blackboard: ${rawUrl}`);
    };
    const original = {
        window: globalThis.window,
        document: globalThis.document,
        fetch: globalThis.fetch,
    };
    // original was captured after assignments; restore to undefined is fine for
    // this test file because nothing else here relies on window/document.
    return {
        calls,
        restore() {
            delete globalThis.window;
            delete globalThis.document;
            delete globalThis.fetch;
        },
    };
}

test("scan normalizes an Ultra document page and caches its body", async () => {
    const fx = fixture();
    const env = installFixture(fx);
    try {
        const first = await scanCourse({});
        assert.equal(first.snapshot.snapshotVersion, SNAPSHOT_VERSION);
        assert.equal(first.snapshot.course.courseId, "_c_1");
        assert.equal(first.snapshot.tree.length, 3);

        const page = first.snapshot.tree[0];
        assert.equal(page.kind, "document");
        assert.equal(page.title, "Week 1");
        assert.equal(page.formType, "page");
        assert.equal(page.modified, 5000);
        assert.equal(page.attachments.length, 1);
        assert.equal(page.attachments[0].fileName, "notes.pdf");
        assert.equal(page.attachments[0].key, "xid-6_1");
        assert.equal(page.children.length, 0);
        assert.equal(page.attachmentScan.status, "succeeded");

        const file = first.snapshot.tree[1];
        assert.equal(file.kind, "file");
        assert.equal(file.file.fileName, "lecture.pdf");
        assert.equal(file.file.size, 909);
        assert.equal(file.file.xid, "xid-2_1");

        assert.equal(first.snapshot.tree[2].kind, "other");
        assert.equal(first.snapshot.tree[2].otherLabel, "External link");

        assert.equal(env.calls.length, 3);
        const rootUrl = new URL(env.calls[0]);
        assert.equal(rootUrl.searchParams.get("fields").includes("body"), false);
        assert.ok(rootUrl.searchParams.get("fields").includes("contentDetail"));
        const detailUrl = new URL(env.calls[2]);
        assert.equal(detailUrl.searchParams.get("fields"), "body,modifiedDate");

        assert.equal(first.docCache._doc_1.version, 5000);
        assert.equal(first.docCache._doc_1.files.length, 1);
        assert.equal(first.snapshot.warnings.length, 0);
    } finally {
        env.restore();
    }
});

test("second scan reuses the cached document body and skips its request", async () => {
    const fx = fixture();
    const env = installFixture(fx);
    try {
        const first = await scanCourse({});
        env.calls.length = 0;
        const second = await scanCourse({ docCache: first.docCache });
        assert.equal(env.calls.some((url) => url.includes("/contents/_doc_1")), false);
        assert.equal(second.snapshot.tree[0].attachments[0].fileName, "notes.pdf");
        assert.equal(second.docCache._doc_1.version, 5000);
    } finally {
        env.restore();
    }
});

test("a changed document modifiedDate triggers a new body request", async () => {
    const oldFx = fixture();
    const env = installFixture(oldFx);
    let first;
    try {
        first = await scanCourse({});
        env.calls.length = 0;
    } finally {
        env.restore();
    }
    const newFx = fixture({ docModified: 5001, displayName: "notes-v2.pdf" });
    const env2 = installFixture(newFx);
    try {
        const second = await scanCourse({ docCache: first.docCache });
        assert.equal(env2.calls.filter((url) => url.includes("/contents/_doc_1")).length, 1);
        assert.equal(second.snapshot.tree[0].attachments[0].fileName, "notes-v2.pdf");
        assert.equal(second.docCache._doc_1.version, 5001);
    } finally {
        env2.restore();
    }
});

test("a failed detail request becomes a scan warning, not an empty document", async () => {
    const fx = fixture({ detailFails: true });
    const env = installFixture(fx);
    try {
        const result = await scanCourse({});
        const page = result.snapshot.tree[0];
        assert.equal(page.attachments.length, 0);
        assert.equal(page.attachmentScan.status, "failed");
        assert.ok(result.snapshot.warnings.some((w) => w.type === "attachment-scan-failed"));
        assert.equal(result.docCache._doc_1, undefined);
    } finally {
        env.restore();
    }
});

test("a failed detail request keeps the previous cached body", async () => {
    const goodFx = fixture();
    const envGood = installFixture(goodFx);
    let first;
    try {
        first = await scanCourse({});
    } finally {
        envGood.restore();
    }
    const badFx = fixture({ docModified: 5001, detailFails: true });
    const envBad = installFixture(badFx);
    try {
        const second = await scanCourse({ docCache: first.docCache });
        const page = second.snapshot.tree[0];
        assert.equal(page.attachmentScan.status, "failed");
        assert.equal(page.attachments[0].fileName, "notes.pdf");
        assert.equal(second.docCache._doc_1.version, 5000);
    } finally {
        envBad.restore();
    }
});

test("scan output can be annotated, diffed, planned and fully synced", async () => {
    const fx = fixture();
    const env = installFixture(fx);
    try {
        const { snapshot } = await scanCourse({});
        const tree = annotateTree(structuredClone(snapshot.tree), null);
        assert.equal(tree[0].kind, "document");
        assert.deepEqual(tree[0].attachments[0].diskName, "notes.pdf");

        const state = createEmptyState("Course (_c_1)");
        const diff = buildArchiveDiff(tree, state);
        assert.equal(diff.summary.added, 2);
        const selectedKeys = selectChangedKeys(tree, diff);
        const plan = buildArchivePlan({ tree, selectedKeys, state, courseId: "_c_1" });
        assert.ok(plan.some((op) => op.type === "write-file" && op.fileName === "notes.pdf"));
        assert.ok(plan.some((op) => op.type === "write-file" && op.fileName === "lecture.pdf"));
        const results = plan.map((op) => ({
            type: op.type,
            contentId: op.contentId,
            fileKey: op.fileKey || "",
            status: "succeeded",
            path: op.path || op.to,
        }));
        const next = applyArchiveResults({ state, tree, plan, results });
        const after = buildArchiveDiff(tree, next);
        assert.deepEqual(after.summary, {
            added: 0,
            modified: 0,
            moved: 0,
            unchanged: 2,
            removed: 0,
        });
    } finally {
        env.restore();
    }
});
