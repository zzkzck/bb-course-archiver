import test from "node:test";
import assert from "node:assert/strict";
import {
    CONTENT_FIELDS,
    buildChildrenUrl,
    buildContentUrl,
    fetchChildren,
    fetchDocumentBody,
} from "../api.js";

const ORIGIN = "https://blackboard.cuhk.edu.hk";
const courseId = "_c_1";

function jsonResponse(payload, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => payload,
    };
}

test("children URL includes Summary view, paging limit and trimmed fields", () => {
    const url = new URL(buildChildrenUrl(courseId, "ROOT", ORIGIN));
    assert.equal(url.pathname, `/learn/api/v1/courses/${courseId}/contents/ROOT/children`);
    assert.equal(url.searchParams.get("@view"), "Summary");
    assert.equal(url.searchParams.get("limit"), "100");
    assert.equal(url.searchParams.get("fields"), CONTENT_FIELDS);
    assert.equal(CONTENT_FIELDS.includes("body"), false);
    assert.ok(CONTENT_FIELDS.includes("modifiedDate"));
    assert.ok(CONTENT_FIELDS.includes("contentDetail"));
});

test("document URL asks only for the body and modifiedDate", () => {
    const url = new URL(buildContentUrl(courseId, "_doc_1", ORIGIN));
    assert.equal(url.pathname, `/learn/api/v1/courses/${courseId}/contents/_doc_1`);
    assert.equal(url.searchParams.get("@view"), "Summary");
    assert.equal(url.searchParams.get("fields"), "body,modifiedDate");
});

test("fetchChildren follows paging.nextPage and merges results", async () => {
    const calls = [];
    const fetchImpl = async (url) => {
        calls.push(url);
        if (calls.length === 1) {
            return jsonResponse({
                results: [{ id: "a" }],
                paging: { nextPage: "/learn/api/v1/courses/_c_1/contents/ROOT/children?offset=1" },
            });
        }
        return jsonResponse({ results: [{ id: "b" }], paging: { nextPage: "" } });
    };
    const items = await fetchChildren(courseId, "ROOT", ORIGIN, { fetchImpl });
    assert.deepEqual(
        items.map((item) => item.id),
        ["a", "b"],
    );
    assert.equal(calls.length, 2);
    assert.ok(calls[1].endsWith("offset=1"));
});

test("fetchChildren fails loudly on HTTP errors and missing collections", async () => {
    await assert.rejects(
        () =>
            fetchChildren(courseId, "ROOT", ORIGIN, {
                fetchImpl: async () => jsonResponse({}, 500),
            }),
        /HTTP 500/,
    );
    await assert.rejects(
        () =>
            fetchChildren(courseId, "ROOT", ORIGIN, {
                fetchImpl: async () => jsonResponse({ paging: {} }),
            }),
        /results collection/,
    );
});

test("fetchChildren detects a paging loop", async () => {
    const payload = {
        results: [],
        paging: { nextPage: buildChildrenUrl(courseId, "ROOT", ORIGIN) },
    };
    await assert.rejects(
        () =>
            fetchChildren(courseId, "ROOT", ORIGIN, {
                fetchImpl: async () => jsonResponse(payload),
            }),
        /paging loop/,
    );
});

test("fetchDocumentBody returns the body or throws on HTTP failure", async () => {
    const body = await fetchDocumentBody(courseId, "_doc_1", ORIGIN, {
        fetchImpl: async () => jsonResponse({ body: { rawText: "<p/>" } }),
    });
    assert.deepEqual(body, { rawText: "<p/>" });
    await assert.rejects(
        () =>
            fetchDocumentBody(courseId, "_doc_1", ORIGIN, {
                fetchImpl: async () => jsonResponse({}, 404),
            }),
        /HTTP 404/,
    );
});
