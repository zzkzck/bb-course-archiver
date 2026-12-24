const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const MAX_SEGMENT_BYTES = 200;
const ILLEGAL_CHARS = /[<>:"/\\|?*\u0000-\u001F]/g;
const EXTENSION_PATTERN = /\.[A-Za-z0-9]{1,10}$/;
const UTF8 = new TextEncoder();

const NAMED_ENTITIES = {
    amp: "&",
    apos: "'",
    gt: ">",
    lt: "<",
    nbsp: "\u00a0",
    quot: '"',
};

export function utf8Length(value) {
    return UTF8.encode(String(value ?? "")).length;
}

export function decodeHtmlEntities(value) {
    return String(value ?? "").replace(
        /&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,
        (match, code) => {
            if (code[0] === "#") {
                const hex = code[1].toLowerCase() === "x";
                const number = Number.parseInt(hex ? code.slice(2) : code.slice(1), hex ? 16 : 10);
                if (!Number.isFinite(number) || number < 0 || number > 0x10ffff) return match;
                try {
                    return String.fromCodePoint(number);
                } catch {
                    return match;
                }
            }
            const named = NAMED_ENTITIES[code.toLowerCase()];
            return named === undefined ? match : named;
        },
    );
}

export function extractBlackboardXid(value) {
    const match = String(value || "").match(/(?:^|\/)(xid-\d+_\d+)(?:[/?#]|$)/i);
    return match ? match[1] : "";
}

export function asciiIdentity(value, fallback = "item") {
    const ascii = String(value || "")
        .replace(/[^A-Za-z0-9._-]/g, "_")
        .replace(/_+/g, "_")
        .replace(/^_+|_+$/g, "");
    return ascii || fallback;
}

export function asciiExtension(fileName) {
    const match = String(fileName || "").match(EXTENSION_PATTERN);
    return match ? match[0] : "";
}

export function buildSafePathSegment(value, fallback = "Item") {
    return finalizeSegment(String(value ?? ""), fallback);
}

/**
 * Local file name for a Blackboard file item. `fileName` is the real upload
 * name and wins over the content title, which is often a human label.
 */
export function fileDiskName(title, fileName, fallback = "File") {
    const ext = asciiExtension(fileName) || asciiExtension(title);
    let base =
        sanitizeDiskSegment(fileName) ||
        sanitizeDiskSegment(title) ||
        asciiIdentity(fallback, "File");
    if (ext) {
        if (base.toLowerCase().endsWith(ext.toLowerCase())) {
            base = base.slice(0, -ext.length);
        }
        base = base.replace(/[\s._]+$/g, "");
    }
    base = base || asciiIdentity(fallback, "File");
    return rejectReserved(limitSegment(withExtension(base, ext)));
}

export function attachmentDiskName(fileName, fallback = "Attachment") {
    const ext = asciiExtension(fileName);
    let base = sanitizeDiskSegment(fileName) || asciiIdentity(fallback, "Attachment");
    if (ext) {
        if (base.toLowerCase().endsWith(ext.toLowerCase())) {
            base = base.slice(0, -ext.length);
        }
        base = base.replace(/[\s._]+$/g, "");
    }
    base = base || asciiIdentity(fallback, "Attachment");
    return rejectReserved(limitSegment(withExtension(base, ext)));
}

/**
 * Return a name that is unique (case-insensitive, NFC) among `usedNames`.
 * The whole name, including the collision suffix, is kept within the byte
 * limit so CJK or emoji names cannot exceed the filesystem's 255-byte cap.
 */
export function makeSiblingSafeName(preferredName, identity, usedNames) {
    const preferred = limitSegment(String(preferredName || "Item"));
    const preferredKey = comparisonKey(preferred);
    if (!usedNames.has(preferredKey)) {
        usedNames.add(preferredKey);
        return preferred;
    }

    const [base, ext] = splitExtension(preferred);
    const identityPart = asciiIdentity(identity, "item").slice(0, 24).replace(/[._-]+$/g, "") || "item";
    let index = 1;
    while (index < 10000) {
        const suffix = index === 1 ? ` [${identityPart}]` : ` [${identityPart}-${index}]`;
        const budget = MAX_SEGMENT_BYTES - utf8Length(ext) - utf8Length(suffix);
        const trimmedBase = truncateToBytes(base, Math.max(1, budget)).replace(/[\s._]+$/g, "") || "Item";
        const candidate = rejectReserved(limitSegment(`${trimmedBase}${suffix}${ext}`));
        const candidateKey = comparisonKey(candidate);
        if (!usedNames.has(candidateKey)) {
            usedNames.add(candidateKey);
            return candidate;
        }
        index += 1;
    }
    throw new Error("Could not generate a unique file name.");
}

export function cleanCourseTitle(value) {
    return String(value || "")
        .replace(/^Content\s*[|/_-]\s*/i, "")
        .replace(/\s*\([^)]*-ULTRA\)\s*$/i, "")
        .trim();
}

/**
 * The course id is part of the directory name. Two sections can share a term
 * and course code (CHLT1002 and CHLT1002HH do at CUHK), so term + code alone
 * is not a unique identity.
 */
export function buildCourseDirectoryName(value, courseId = "") {
    const text = String(value || "");
    const term = text.match(/\b\d{4}R\d\b/i)?.[0]?.toUpperCase() || "";
    const code = text.match(/\b[A-Z]{4}\d{4}[A-Z0-9]*\b/i)?.[0]?.toUpperCase() || "";
    const base = [term, code].filter(Boolean).join(" ");
    const id = String(courseId || "")
        .replace(/^_+|_+$/g, "")
        .replace(/[^A-Za-z0-9._-]/g, "_");
    if (base) {
        return finalizeSegment(id ? `${base} (${id})` : base, "Course");
    }
    const cleanedTitle = sanitizeDiskSegment(text);
    if (cleanedTitle) {
        return finalizeSegment(id ? `${cleanedTitle} (${id})` : cleanedTitle, "Course");
    }
    return finalizeSegment(id || "Course", "Course");
}

export function pathsEqual(left, right) {
    return (
        Array.isArray(left) &&
        Array.isArray(right) &&
        left.length === right.length &&
        left.every((value, index) => value === right[index])
    );
}

export function pathKey(path) {
    return (path || []).join("\u0000");
}

export function sanitizeDiskSegment(value) {
    return String(value ?? "")
        .normalize("NFC")
        .replace(/\s+/g, " ")
        .replace(ILLEGAL_CHARS, "_")
        .replace(/\.+$/g, "")
        .replace(/^[\s._]+|[\s._]+$/g, "")
        .trim();
}

function finalizeSegment(value, fallback) {
    const safe = sanitizeDiskSegment(value);
    if (safe) return rejectReserved(limitSegment(safe));
    const fallbackSafe = sanitizeDiskSegment(fallback);
    return rejectReserved(limitSegment(fallbackSafe || "Item"));
}

function rejectReserved(value) {
    const [base, ext] = splitExtension(value);
    if (!WINDOWS_RESERVED.test(base)) return value;
    return `${base}-item${ext}`;
}

function limitSegment(value, maxBytes = MAX_SEGMENT_BYTES) {
    if (utf8Length(value) <= maxBytes) return value;
    const [base, ext] = splitExtension(value);
    const budget = Math.max(1, maxBytes - utf8Length(ext));
    const trimmed = truncateToBytes(base, budget).replace(/[\s._]+$/g, "");
    return `${trimmed || "Item"}${ext}`;
}

function withExtension(base, ext) {
    if (!ext) return base;
    if (base.toLowerCase().endsWith(ext.toLowerCase())) return base;
    return `${base}${ext}`;
}

function splitExtension(value) {
    const match = String(value).match(EXTENSION_PATTERN);
    if (!match) return [String(value), ""];
    return [value.slice(0, -match[0].length), match[0]];
}

function truncateToBytes(value, maxBytes) {
    let result = "";
    let used = 0;
    for (const character of String(value)) {
        const size = utf8Length(character);
        if (used + size > maxBytes) break;
        result += character;
        used += size;
    }
    return result;
}

function comparisonKey(value) {
    return value.normalize("NFC").toLowerCase();
}
