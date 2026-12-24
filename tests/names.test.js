import test from "node:test";
import assert from "node:assert/strict";
import {
    asciiIdentity,
    attachmentDiskName,
    buildCourseDirectoryName,
    buildSafePathSegment,
    decodeHtmlEntities,
    extractBlackboardXid,
    fileDiskName,
    makeSiblingSafeName,
    pathKey,
    pathsEqual,
    sanitizeDiskSegment,
    utf8Length,
} from "../names.js";

test("decodes HTML entities once", () => {
    assert.equal(
        decodeHtmlEntities("A &amp; B &lt;x&gt; &quot;q&quot; &#39;s&#x27;"),
        "A & B <x> \"q\" 's'",
    );
    assert.equal(decodeHtmlEntities("&amp;lt;"), "&lt;");
    assert.equal(decodeHtmlEntities("&unknown;"), "&unknown;");
});

test("extracts xid from Blackboard webdav paths", () => {
    assert.equal(
        extractBlackboardXid(
            "/bbcswebdav/pid-7394478-dt-content-rid-109998421_1/xid-109998421_1",
        ),
        "xid-109998421_1",
    );
    assert.equal(extractBlackboardXid("/bbcswebdav/xid-7_2?x=1"), "xid-7_2");
    assert.equal(extractBlackboardXid("/bbcswebdav/pid-1-dt-content-rid-2_1/file.pdf"), "");
});

test("sanitizes illegal characters but keeps Unicode", () => {
    assert.equal(sanitizeDiskSegment("  筆記:第一課/?.  "), "筆記_第一課");
    assert.equal(sanitizeDiskSegment("...hidden..."), "hidden");
    assert.equal(sanitizeDiskSegment("a  b\tc"), "a b c");
    assert.equal(buildSafePathSegment("", "fallback"), "fallback");
    assert.equal(buildSafePathSegment("😀 emoji"), "😀 emoji");
});

test("Windows reserved names are protected", () => {
    assert.equal(buildSafePathSegment("CON"), "CON-item");
    assert.equal(buildSafePathSegment("con.txt"), "con-item.txt");
    assert.equal(buildSafePathSegment("console"), "console");
});

test("fileDiskName prefers the uploaded fileName and keeps its extension", () => {
    assert.equal(fileDiskName("Lecture 1", "lecture.pdf", "xid-1_1"), "lecture.pdf");
    assert.equal(fileDiskName("Lecture 1", "lecture.PDF", "xid-1_1"), "lecture.PDF");
    assert.equal(fileDiskName("Lab Sheet", "", "xid-2_1"), "Lab Sheet");
    assert.equal(fileDiskName("", "notes.tar.gz", "xid-3_1"), "notes.tar.gz");
    assert.equal(fileDiskName("a/b:c", "a/b:c", "xid-4_1"), "a_b_c");
});

test("Unicode names stay under the byte limit and keep their extension", () => {
    const name = attachmentDiskName("课".repeat(120) + ".pdf");
    assert.ok(utf8Length(name) <= 200, `expected <= 200 bytes, got ${utf8Length(name)}`);
    assert.ok(name.endsWith(".pdf"));
    assert.ok(name.startsWith("课"));

    const emoji = attachmentDiskName("😀".repeat(100) + ".png");
    assert.ok(utf8Length(emoji) <= 200);
    assert.ok(emoji.endsWith(".png"));
    assert.equal(emoji.includes("\ufffd"), false);
    assert.equal([...emoji].some((ch) => ch === "\ud83d"), false);
});

test("sibling names are unique case-insensitively and still byte-safe", () => {
    const used = new Set();
    const first = makeSiblingSafeName("File.txt", "id-1", used);
    const second = makeSiblingSafeName("file.txt", "id-2", used);
    assert.equal(first, "File.txt");
    assert.notEqual(second.toLowerCase(), first.toLowerCase());
    assert.ok(second.endsWith(".txt"));
    assert.ok(utf8Length(second) <= 200);

    const usedLong = new Set();
    const a = makeSiblingSafeName("课".repeat(120) + ".pdf", "xid-1_1", usedLong);
    const b = makeSiblingSafeName("课".repeat(120) + ".pdf", "xid-2_1", usedLong);
    assert.ok(utf8Length(a) <= 200);
    assert.ok(utf8Length(b) <= 200);
    assert.notEqual(a, b);
    assert.ok(b.endsWith(".pdf"));
});

test("duplicate suffixes avoid colliding with an existing suffixed name", () => {
    const used = new Set();
    assert.equal(makeSiblingSafeName("A.pdf", "xid-1_1", used), "A.pdf");
    assert.equal(makeSiblingSafeName("A.pdf", "xid-1_1", used), "A [xid-1_1].pdf");
    const name = makeSiblingSafeName("A.pdf", "xid-1_1", used);
    assert.equal(name, "A [xid-1_1-2].pdf");
    assert.ok(name.endsWith(".pdf"));
});

test("course directory includes term, code and the stable course id", () => {
    const one = buildCourseDirectoryName(
        "2026R1 University Chinese II (CHLT1002HH)",
        "_266272_1",
    );
    const two = buildCourseDirectoryName(
        "2026R1 University Chinese II (CHLT1002)",
        "_287423_1",
    );
    assert.notEqual(one, two);
    assert.ok(one.includes("2026R1"));
    assert.ok(one.includes("CHLT1002HH"));
    assert.ok(one.includes("266272_1"));
    assert.ok(two.includes("287423_1"));

    const fallback = buildCourseDirectoryName("Untitled", "_abc_1");
    assert.ok(fallback.includes("abc_1"));
});

test("asciiIdentity and path helpers behave predictably", () => {
    assert.equal(asciiIdentity("_286907_1", "Item"), "286907_1");
    assert.equal(asciiIdentity("///", "Item"), "Item");
    assert.ok(pathsEqual(["a", "b"], ["a", "b"]));
    assert.equal(pathsEqual(["a"], ["A"]), false);
    assert.equal(pathKey(["a", "b"]), "a\u0000b");
});
