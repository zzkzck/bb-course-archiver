import test from "node:test";
import assert from "node:assert/strict";
import { fetchValidatedBlob, isHtmlFileName } from "../downloader.js";

function response({ status = 200, contentType = "application/pdf", size = 4 } = {}) {
    const bytes = new Uint8Array(size).fill(65);
    return {
        status,
        ok: status >= 200 && status < 300,
        headers: { get: (name) => (name.toLowerCase() === "content-type" ? contentType : null) },
        blob: async () => new Blob([bytes], { type: contentType }),
    };
}

test("fetches and accepts JSON, SVG and HTML files by name rather than MIME", async () => {
    for (const [fileName, contentType] of [
        ["data.json", "application/json"],
        ["diagram.svg", "image/svg+xml"],
        ["page.html", "text/html"],
        ["notes.txt", "text/plain"],
    ]) {
        const blob = await fetchValidatedBlob("/bbcswebdav/xid-1_1", 4, {
            fileName,
            fetchImpl: async () => response({ contentType }),
        });
        assert.equal(blob.size, 4);
    }
});

test("an HTML sign-in page is reported as session expiry for non-HTML files", async () => {
    await assert.rejects(
        () =>
            fetchValidatedBlob("/bbcswebdav/xid-1_1", null, {
                fileName: "lecture.pdf",
                fetchImpl: async () => response({ contentType: "text/html; charset=utf-8" }),
            }),
        (error) => error.code === "SESSION_EXPIRED",
    );
});

test("401 and 403 are session errors", async () => {
    for (const status of [401, 403]) {
        await assert.rejects(
            () =>
                fetchValidatedBlob("/bbcswebdav/xid-1_1", null, {
                    fileName: "lecture.pdf",
                    fetchImpl: async () => response({ status }),
                }),
            (error) => error.code === "SESSION_EXPIRED",
        );
    }
});

test("a wrong body size is rejected", async () => {
    await assert.rejects(
        () =>
            fetchValidatedBlob("/bbcswebdav/xid-1_1", 99, {
                fileName: "lecture.pdf",
                fetchImpl: async () => response({ size: 4 }),
            }),
        (error) => error.code === "SIZE_MISMATCH",
    );
});

test("a stalled request times out", async () => {
    await assert.rejects(
        () =>
            fetchValidatedBlob("/bbcswebdav/xid-1_1", null, {
                fileName: "lecture.pdf",
                timeoutMs: 10,
                fetchImpl: (_url, options) =>
                    new Promise((_resolve, reject) => {
                        options.signal.addEventListener("abort", () => {
                            const error = new Error("aborted");
                            error.name = "AbortError";
                            reject(error);
                        });
                    }),
            }),
        (error) => error.code === "TIMEOUT",
    );
});

test("HTML extension check", () => {
    assert.equal(isHtmlFileName("a.html"), true);
    assert.equal(isHtmlFileName("a.HTM"), true);
    assert.equal(isHtmlFileName("a.pdf"), false);
    assert.equal(isHtmlFileName(""), false);
});
