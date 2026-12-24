import { BLACKBOARD_ORIGIN } from "./school.js";
import { decodeHtmlEntities, extractBlackboardXid } from "./names.js";
import { parseFileSize } from "./size.js";

const ANCHOR_PATTERN = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
const MEDIA_PATTERN = /<(img|source|video|audio|embed|object)\b([^>]*)>/gi;
const ATTRIBUTE_PATTERN = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const MEDIA_URL_ATTRIBUTE = {
    audio: "src",
    embed: "src",
    img: "src",
    object: "data",
    source: "src",
    video: "src",
};

/**
 * Extract downloadable files from a Blackboard document body.
 *
 * The body is real BBML/HTML: anchors carry `href="/bbcswebdav/..."` plus a
 * `data-bbfile` JSON blob; images, audio and video can point at `/bbcswebdav/`
 * directly through a `src` attribute. Both are files a student may need.
 */
export function extractAttachmentsFromHtml(html, { contentId = "", warnings = [] } = {}) {
    const source = String(html || "");
    let candidates = null;
    if (typeof DOMParser === "function") {
        try {
            candidates = candidatesFromDom(source);
        } catch {
            candidates = null;
        }
    }
    if (!candidates) candidates = candidatesFromRegex(source);

    const attachments = [];
    const seenPaths = new Set();
    const seenKeys = new Set();

    function addAttachment({ attrs, text, tagName }) {
        const rawUrl = tagName === "a" ? attrs.href : attrs[MEDIA_URL_ATTRIBUTE[tagName]];
        if (!rawUrl) return;
        let parsed;
        try {
            parsed = new URL(decodeHtmlEntities(rawUrl), BLACKBOARD_ORIGIN);
        } catch {
            return;
        }
        if (!parsed.pathname.toLowerCase().includes("/bbcswebdav/")) return;

        if (seenPaths.has(parsed.pathname)) return;

        const metadata = parseDataFileMetadata(attrs["data-bbfile"], { contentId, warnings });
        const altText = decodeHtmlEntities(attrs.alt || "").trim();
        const anchorText = tagName === "a" ? stripTags(text) : "";
        const fileName = firstNonEmpty(
            metadata.displayName,
            metadata.linkName,
            metadata.alternativeText,
            altText,
            anchorText,
            fileNameFromPath(parsed.pathname),
        );

        if (!fileName) {
            warnings.push({
                type: "attachment-name",
                contentId,
                message: "Skipped a document attachment without a readable filename.",
            });
            return;
        }

        const xid = extractBlackboardXid(parsed.pathname);
        const key = xid || parsed.pathname;
        if (seenKeys.has(key)) return;

        seenPaths.add(parsed.pathname);
        seenKeys.add(key);
        attachments.push({
            key,
            xid,
            fileName,
            mimeType: String(metadata.mimeType || ""),
            size: parseFileSize(metadata.fileSize),
            url: parsed.pathname + parsed.search,
            urlKey: parsed.pathname,
        });
    }

    for (const candidate of candidates) addAttachment(candidate);

    return attachments;
}

function candidatesFromDom(source) {
    const parsed = new DOMParser().parseFromString(source, "text/html");
    const nodes = parsed.querySelectorAll(
        "a[href], img[src], video[src], audio[src], source[src], embed[src], object[data]",
    );
    return Array.from(nodes).map((element) => {
        const tagName = String(element.tagName || "").toLowerCase();
        const attrs = {};
        for (const attribute of Array.from(element.attributes || [])) {
            attrs[attribute.name.toLowerCase()] = attribute.value;
        }
        return {
            tagName,
            attrs,
            text: tagName === "a" ? element.textContent || "" : "",
        };
    });
}

/**
 * Regex fallback for Node tests (no DOMParser). In the browser the DOMParser
 * path is preferred because a literal ">" inside a quoted attribute value
 * would otherwise truncate a start tag.
 */
function candidatesFromRegex(source) {
    const clean = source
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
        .replace(/<!--[\s\S]*?-->/g, " ");
    const candidates = [];
    ANCHOR_PATTERN.lastIndex = 0;
    let match;
    while ((match = ANCHOR_PATTERN.exec(clean))) {
        candidates.push({
            attrs: parseAttributes(match[1]),
            text: match[2],
            tagName: "a",
        });
    }
    MEDIA_PATTERN.lastIndex = 0;
    while ((match = MEDIA_PATTERN.exec(clean))) {
        candidates.push({
            attrs: parseAttributes(match[2]),
            text: "",
            tagName: match[1].toLowerCase(),
        });
    }
    return candidates;
}

export function parseAttributes(source) {
    const attrs = {};
    const pattern = new RegExp(ATTRIBUTE_PATTERN.source, "g");
    let match;
    while ((match = pattern.exec(String(source || "")))) {
        const name = match[1].toLowerCase();
        if (attrs[name] !== undefined) continue;
        const raw = match[2] ?? match[3] ?? match[4] ?? "";
        attrs[name] = decodeHtmlEntities(raw);
    }
    return attrs;
}

export function parseDataFileMetadata(value, { contentId = "", warnings = [] } = {}) {
    if (!value) return {};
    let candidate = String(value);
    for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
            const parsed = JSON.parse(candidate);
            return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
        } catch {
            const next = decodeHtmlEntities(candidate);
            if (next === candidate) break;
            candidate = next;
        }
    }
    warnings.push({
        type: "attachment-metadata",
        contentId,
        message: "Could not read one attachment's metadata; used the link text instead.",
    });
    return {};
}

export function stripTags(value) {
    return decodeHtmlEntities(String(value || "").replace(/<[^>]*>/g, " "))
        .replace(/\s+/g, " ")
        .trim();
}

function fileNameFromPath(pathname) {
    const last = String(pathname || "").split("/").filter(Boolean).pop() || "";
    try {
        return decodeURIComponent(last);
    } catch {
        return last;
    }
}

function firstNonEmpty(...values) {
    for (const value of values) {
        const text = decodeHtmlEntities(String(value ?? "")).replace(/\s+/g, " ").trim();
        if (text) return text;
    }
    return "";
}
