import test from "node:test";
import assert from "node:assert/strict";
import {
    extractAttachmentsFromHtml,
    parseAttributes,
    parseDataFileMetadata,
} from "../attachments.js";

const META =
    "{&quot;linkName&quot;:&quot;AI Guide.pdf&quot;,&quot;displayName&quot;:&quot;AI Guide.pdf&quot;,&quot;mimeType&quot;:&quot;application/pdf&quot;,&quot;alternativeText&quot;:&quot;AI Guide.pdf&quot;,&quot;isDecorative&quot;:false,&quot;render&quot;:&quot;inline&quot;,&quot;viewerUrl&quot;:&quot;https://blackboard.cuhk.edu.hk/bbcswebdav/pid-1-dt-content-rid-2_1/xid-2_1?locale=en_US&amp;isInlineRender=true&quot;}";

test("extracts a data-bbfile anchor like the real Ultra HTML", () => {
    const html = `<a data-bbid="bbml-editor-id_1" data-bbfile="${META}" href="https://blackboard.cuhk.edu.hk/bbcswebdav/pid-1-dt-content-rid-2_1/xid-2_1?locale=en_US&amp;isInlineRender=true"><span>AI Guide.pdf</span></a>`;
    const warnings = [];
    const files = extractAttachmentsFromHtml(html, { contentId: "_doc_1", warnings });
    assert.equal(files.length, 1);
    const file = files[0];
    assert.equal(file.key, "xid-2_1");
    assert.equal(file.xid, "xid-2_1");
    assert.equal(file.fileName, "AI Guide.pdf");
    assert.equal(file.mimeType, "application/pdf");
    assert.equal(file.urlKey, "/bbcswebdav/pid-1-dt-content-rid-2_1/xid-2_1");
    assert.equal(file.url, "/bbcswebdav/pid-1-dt-content-rid-2_1/xid-2_1?locale=en_US&isInlineRender=true");
    assert.deepEqual(warnings, []);
});

test("duplicate rawText/displayText anchors are deduplicated by path", () => {
    const html = `<a href="/bbcswebdav/xid-9_1">notes.pdf</a><a href="/bbcswebdav/xid-9_1?copy=1">notes.pdf</a>`;
    const files = extractAttachmentsFromHtml(html, { contentId: "_doc" });
    assert.equal(files.length, 1);
    assert.equal(files[0].fileName, "notes.pdf");
});

test("images with bbcswebdav src are extracted too", () => {
    const html = `<p><img src="/bbcswebdav/pid-7361773-dt-content-rid-96769986_1/xid-96769986_1" alt="diagram.png"></p>`;
    const files = extractAttachmentsFromHtml(html, { contentId: "_doc" });
    assert.equal(files.length, 1);
    assert.equal(files[0].fileName, "diagram.png");
    assert.equal(files[0].key, "xid-96769986_1");
    assert.equal(files[0].urlKey, "/bbcswebdav/pid-7361773-dt-content-rid-96769986_1/xid-96769986_1");
});

test("non-webdav links and external resources are ignored", () => {
    const html = `<a href="https://example.com/a.pdf">a</a><img src="https://example.com/i.png" alt="i"><a href="/ultra/courses/_1/outline">outline</a>`;
    const files = extractAttachmentsFromHtml(html, { contentId: "_doc" });
    assert.equal(files.length, 0);
});

test("an anchor without metadata uses its text and keeps a path-derived key", () => {
    const html = `<a href="/bbcswebdav/pid-7-dt-content-rid-1_1/readme.txt">Read me</a>`;
    const files = extractAttachmentsFromHtml(html, { contentId: "_doc" });
    assert.equal(files.length, 1);
    assert.equal(files[0].fileName, "Read me");
    assert.equal(files[0].mimeType, "");
    assert.equal(files[0].key, "/bbcswebdav/pid-7-dt-content-rid-1_1/readme.txt");
});

test("double-encoded metadata is parsed after another entity decode", () => {
    const warnings = [];
    const meta = parseDataFileMetadata(
        "{&amp;quot;displayName&amp;quot;:&amp;quot;x.pdf&amp;quot;}",
        { contentId: "_doc", warnings },
    );
    assert.equal(meta.displayName, "x.pdf");
    assert.deepEqual(warnings, []);
});

test("unparseable metadata warns but still extracts using the anchor text", () => {
    const warnings = [];
    const html = `<a href="/bbcswebdav/xid-3_1" data-bbfile="not-json">Fallback.pdf</a>`;
    const files = extractAttachmentsFromHtml(html, { contentId: "_doc", warnings });
    assert.equal(files.length, 1);
    assert.equal(files[0].fileName, "Fallback.pdf");
    assert.equal(warnings[0].type, "attachment-metadata");
});

test("attribute parser handles quoted, single-quoted and bare values", () => {
    assert.deepEqual(parseAttributes(`data-x="a b" hidden data-y='c' data-z=d`), {
        "data-x": "a b",
        hidden: "",
        "data-y": "c",
        "data-z": "d",
    });
});

test("uses DOMParser in the browser so a > inside an attribute cannot truncate a tag", () => {
    const original = globalThis.DOMParser;
    class FakeElement {
        constructor() {
            this.tagName = "A";
            this.attributes = [
                { name: "title", value: "1 > 0" },
                {
                    name: "href",
                    value: "/bbcswebdav/pid-1-dt-content-rid-2_1/xid-2_1",
                },
                {
                    name: "data-bbfile",
                    value: JSON.stringify({
                        displayName: "dom.pdf",
                        mimeType: "application/pdf",
                    }),
                },
            ];
            this.textContent = "dom.pdf";
        }
    }
    globalThis.DOMParser = class {
        parseFromString(html) {
            assert.ok(html.includes("title=\"1 > 0\""));
            return { querySelectorAll: () => [new FakeElement()] };
        }
    };
    try {
        const files = extractAttachmentsFromHtml(
            '<a title="1 > 0" href="/bbcswebdav/pid-1-dt-content-rid-2_1/xid-2_1" data-bbfile="{&quot;displayName&quot;:&quot;dom.pdf&quot;}">dom.pdf</a>',
            { contentId: "_doc" },
        );
        assert.equal(files.length, 1);
        assert.equal(files[0].fileName, "dom.pdf");
        assert.equal(files[0].key, "xid-2_1");
    } finally {
        if (original === undefined) delete globalThis.DOMParser;
        else globalThis.DOMParser = original;
    }
});
