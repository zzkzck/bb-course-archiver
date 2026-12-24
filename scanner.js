import { fetchChildren, fetchDocumentBody } from "./api.js";
import { extractAttachmentsFromHtml } from "./attachments.js";
import {
    canonicalUrlPath,
    makeFileKey,
    normalizeVersion,
    versionsEqual,
} from "./model.js";
import { decodeHtmlEntities, extractBlackboardXid } from "./names.js";
import { getCourseIdFromUrl } from "./school.js";
import { parseFileSize } from "./size.js";

export const SNAPSHOT_VERSION = 4;
const DOCUMENT_CONCURRENCY = 4;

/**
 * Scan a Blackboard Ultra course outline.
 *
 * Pass 1 reads only outline metadata (`fields`). Pass 2 fetches the HTML body
 * of documents whose modifiedDate differs from the previous scan (or that are
 * not cached yet). The returned docCache lets the next scan skip unchanged
 * document bodies entirely.
 */
export async function scanCourse({ docCache = {} } = {}) {
    const origin = window.location.origin;
    const courseId = getCourseIdFromUrl(window.location.href);
    if (!courseId) throw new Error("Missing courseId.");

    const warnings = [];
    const visited = new Set();
    const rawTree = await readRawTree(courseId, "ROOT", origin, visited);
    const documentNodes = [];
    collectDocumentNodes(rawTree, documentNodes);

    const previousCache = normalizeDocCache(docCache);
    const nextCache = {};
    const details = new Map();

    await mapLimit(documentNodes, DOCUMENT_CONCURRENCY, async (rawNode) => {
        const item = rawNode.item;
        const version = normalizeVersion(item.modifiedDate);
        const cached = previousCache[item.id];
        if (cached && version !== null && versionsEqual(cached.version, version)) {
            details.set(item.id, { status: "succeeded", files: cached.files, error: "" });
            nextCache[item.id] = cached;
            return;
        }

        try {
            const body = await fetchDocumentBody(courseId, item.id, origin);
            const html = [body?.rawText, body?.displayText]
                .filter(Boolean)
                .join("\n");
            const files = extractAttachmentsFromHtml(html, {
                contentId: item.id,
                warnings,
            });
            details.set(item.id, { status: "succeeded", files, error: "" });
            nextCache[item.id] = { version, files };
        } catch (error) {
            const message = error?.message || String(error);
            details.set(item.id, {
                status: "failed",
                files: cached?.files || [],
                error: message,
            });
            if (cached) nextCache[item.id] = cached;
            warnings.push({
                type: "attachment-scan-failed",
                contentId: item.id,
                message: `Could not read attachments for "${decodeTitle(item.title)}". ${message}`,
            });
        }
    });

    const tree = normalizeTree(rawTree, details, warnings);
    const courseTitle = decodeTitle(document.title) || "Blackboard Course";

    const snapshot = {
        snapshotVersion: SNAPSHOT_VERSION,
        generatedAt: new Date().toISOString(),
        generator: {
            name: "BB Course Archiver",
            version: globalThis.chrome?.runtime?.getManifest?.().version || "0.5.0",
        },
        course: {
            courseId,
            title: courseTitle,
            url: window.location.href,
        },
        tree,
        warnings,
    };

    return { snapshot, docCache: nextCache };
}

async function readRawTree(courseId, contentId, origin, visited) {
    if (contentId !== "ROOT") {
        if (visited.has(contentId)) return [];
        visited.add(contentId);
    }
    const items = sortByPosition(await fetchChildren(courseId, contentId, origin));
    const nodes = [];
    for (const item of items) {
        const rawNode = { item, children: [] };
        if (isContainerItem(item) && item.id) {
            rawNode.children = await readRawTree(courseId, item.id, origin, visited);
        }
        nodes.push(rawNode);
    }
    return nodes;
}

function normalizeTree(rawNodes, details, warnings) {
    return rawNodes.map((rawNode) => normalizeNode(rawNode, details, warnings)).filter(Boolean);
}

function normalizeNode(rawNode, details, warnings) {
    const item = rawNode.item;
    const handler = String(item.contentHandler || "");
    const title = decodeTitle(item.title);
    const modified = normalizeVersion(item.modifiedDate);
    const base = {
        id: item.id,
        parentId: item.parentId || "",
        title,
        modified,
        position: typeof item.position === "number" ? item.position : 0,
        path: [],
    };

    if (handler === "resource/x-bb-folder" && isPageFolder(item)) {
        const bodies = rawNode.children.filter(
            (child) => child.item.contentHandler === "resource/x-bb-document",
        );
        const otherChildren = rawNode.children
            .filter((child) => child.item.contentHandler !== "resource/x-bb-document")
            .map((child) => normalizeNode(child, details, warnings))
            .filter(Boolean);

        let status = "succeeded";
        let error = "";
        const files = [];
        for (const body of bodies) {
            const detail = details.get(body.item.id);
            if (!detail) continue;
            if (detail.status === "failed") {
                status = "failed";
                error = error || detail.error || "";
            }
            files.push(...(detail.files || []));
        }
        const bodyVersion = latestVersion(bodies.map((body) => body.item.modifiedDate));
        return {
            ...base,
            kind: "document",
            modified: bodyVersion ?? modified,
            attachments: uniqueAttachments(files),
            attachmentScan: { status, error },
            children: otherChildren,
            formType: "page",
        };
    }

    if (
        handler === "resource/x-bb-folder" ||
        handler === "resource/x-bb-lesson" ||
        handler === "resource/x-bb-learning-module"
    ) {
        return {
            ...base,
            kind: "folder",
            children: normalizeTree(rawNode.children, details, warnings),
        };
    }

    if (handler === "resource/x-bb-file") {
        const file = fileFromItem(item, title, warnings);
        return { ...base, kind: "file", file, children: [] };
    }

    if (handler === "resource/x-bb-document") {
        const detail = details.get(item.id) || {
            status: "failed",
            files: [],
            error: "Missing document detail.",
        };
        return {
            ...base,
            kind: "document",
            attachments: uniqueAttachments(detail.files || []),
            attachmentScan: { status: detail.status, error: detail.error || "" },
            children: [],
            formType: "standalone",
        };
    }

    return {
        ...base,
        kind: "other",
        otherLabel: labelForOther(handler),
        children: [],
    };
}

function fileFromItem(item, title, warnings) {
    const detail = item.contentDetail?.["resource/x-bb-file"] || {};
    const file = detail.file || {};
    const url = String(file.permanentUrl || "");
    const xid = extractBlackboardXid(url) || String(file.xid || "");
    const fileName = decodeTitle(file.fileName) || title;
    if (!url) {
        warnings.push({
            type: "missing-file-url",
            contentId: item.id,
            message: `File "${title}" has no download URL.`,
        });
    }
    return {
        key: makeFileKey({ xid, url, fallback: item.id }),
        xid,
        fileName,
        mimeType: String(file.mimeType || ""),
        size: parseFileSize(file.fileSize),
        url,
        urlKey: canonicalUrlPath(url),
    };
}

function collectDocumentNodes(rawNodes, result) {
    for (const rawNode of rawNodes) {
        if (rawNode.item.contentHandler === "resource/x-bb-document") {
            result.push(rawNode);
        }
        if (rawNode.children?.length) collectDocumentNodes(rawNode.children, result);
    }
}

function isPageFolder(item) {
    return item?.contentHandler === "resource/x-bb-folder" &&
        item.contentDetail?.["resource/x-bb-folder"]?.isBbPage === true;
}

function isContainerItem(item) {
    if (isPageFolder(item)) return true;
    const handler = String(item.contentHandler || "");
    if (
        handler === "resource/x-bb-folder" ||
        handler === "resource/x-bb-lesson" ||
        handler === "resource/x-bb-learning-module"
    ) {
        return true;
    }
    return Object.values(item.contentDetail || {}).some(
        (detail) => detail && (detail.isFolder === true || detail.isLesson === true),
    );
}

function sortByPosition(items) {
    return [...items].sort((left, right) => {
        const a = typeof left.position === "number" ? left.position : 0;
        const b = typeof right.position === "number" ? right.position : 0;
        return a - b;
    });
}

function uniqueAttachments(files) {
    const seen = new Set();
    const result = [];
    for (const file of files) {
        const key = file.key || file.urlKey || file.url;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        result.push(file);
    }
    return result;
}

function normalizeDocCache(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const result = {};
    for (const [id, entry] of Object.entries(value)) {
        if (!entry || !Array.isArray(entry.files)) continue;
        result[id] = { version: normalizeVersion(entry.version), files: entry.files };
    }
    return result;
}

function latestVersion(values) {
    const valid = values.map(normalizeVersion).filter((value) => value !== null);
    if (valid.length === 0) return null;
    let best = valid[0];
    let bestComparable = comparableVersion(best);
    for (const value of valid.slice(1)) {
        const comparable = comparableVersion(value);
        if (comparable > bestComparable) {
            best = value;
            bestComparable = comparable;
        }
    }
    return best;
}

function comparableVersion(value) {
    if (typeof value === "number") return value;
    const parsed = Date.parse(String(value));
    return Number.isFinite(parsed) ? parsed : 0;
}

function decodeTitle(value) {
    return decodeHtmlEntities(String(value || "")).replace(/\s+/g, " ").trim();
}

function labelForOther(handler) {
    if (handler === "resource/x-bb-externallink") return "External link";
    if (handler === "resource/x-bb-courselink") return "Course link";
    if (handler === "resource/x-bb-forumlink") return "Discussion link";
    if (handler.startsWith("resource/x-bb-bltiplacement-") || handler === "resource/x-bb-blti-link") {
        return "LTI tool";
    }
    if (
        handler === "resource/x-bb-asmt-test-link" ||
        handler.includes("assessment") ||
        handler.includes("asmt")
    ) {
        return "Assessment";
    }
    if (handler === "resource/x-bb-syllabus") return "Syllabus";
    return "Unsupported";
}

async function mapLimit(values, limit, worker) {
    let index = 0;
    async function run() {
        while (index < values.length) {
            const current = index;
            index += 1;
            await worker(values[current], current);
        }
    }
    await Promise.all(
        Array.from({ length: Math.min(limit, values.length) }, () => run()),
    );
}
