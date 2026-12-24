import {
    canonicalUrlPath,
    desiredFilePath,
    indexTree,
    normalizeVersion,
} from "./model.js";

export const STATE_VERSION = 2;

export function createEmptyState(directoryName = "") {
    return { schemaVersion: STATE_VERSION, directoryName, items: {} };
}

export function normalizeCourseState(value) {
    if (!value || typeof value !== "object") return null;
    if (value.schemaVersion !== STATE_VERSION) return null;
    if (!value.items || typeof value.items !== "object" || Array.isArray(value.items)) return null;
    return {
        schemaVersion: STATE_VERSION,
        directoryName: typeof value.directoryName === "string" ? value.directoryName : "",
        items: value.items,
    };
}

/**
 * Recover a course's sync state from the archive folder itself. This is the
 * fallback used after a reinstall or on another computer, where IndexedDB is
 * empty but the archived folder (and .bb/course.json + .bb/state.json) exists.
 * The course is matched by courseId, not by directory name, so a renamed
 * course folder or a changed course title does not prevent recovery.
 */
export async function restoreStateFromArchiveRoot(rootHandle, courseId) {
    if (!rootHandle || !courseId || typeof rootHandle.entries !== "function") return null;
    try {
        for await (const [name, entry] of rootHandle.entries()) {
            if (entry?.kind !== "directory") continue;
            try {
                const bb = await entry.getDirectoryHandle(".bb");
                const courseFile = await (await bb.getFileHandle("course.json")).getFile();
                const course = JSON.parse(await courseFile.text());
                if (course?.courseId !== courseId) continue;
                const stateFile = await (await bb.getFileHandle("state.json")).getFile();
                const state = normalizeCourseState(JSON.parse(await stateFile.text()));
                if (!state) continue;
                return { ...state, directoryName: name || state.directoryName };
            } catch {
                continue;
            }
        }
    } catch {
        return null;
    }
    return null;
}

/**
 * Advance the per-course synced state using only operations that actually
 * succeeded. A failed attachment never advances the item; a partially
 * archived document keeps the previous receipt for every untouched file.
 */
export function applyArchiveResults({ state, tree, plan, results }) {
    const previousState = state || createEmptyState();
    const next = {
        schemaVersion: STATE_VERSION,
        directoryName: previousState.directoryName || "",
        items: { ...(previousState.items || {}) },
    };
    if (!Array.isArray(plan) || !Array.isArray(results) || plan.length !== results.length) {
        throw new Error("Plan and results are not aligned.");
    }

    const nodes = indexTree(tree);
    const successes = new Map();
    plan.forEach((op, index) => {
        const result = results[index];
        if (result?.status !== "succeeded") return;
        if (!op.contentId) return;
        const list = successes.get(op.contentId) || [];
        list.push(op);
        successes.set(op.contentId, list);
    });

    for (const [contentId, ops] of successes) {
        const node = nodes.get(contentId);
        if (!node) continue;
        const previous = next.items[contentId];

        if (node.kind === "folder") {
            if (ops.some((op) => op.type === "ensure-dir")) {
                next.items[contentId] = {
                    kind: "folder",
                    path: [...node.path],
                    version: normalizeVersion(node.modified),
                };
            }
            continue;
        }

        if (node.kind === "file") {
            if (!node.file?.key) continue;
            if (!ops.some((op) => op.type === "write-file" || op.type === "rename")) continue;
            const files = previous?.kind === "file" ? { ...(previous.files || {}) } : {};
            files[node.file.key] = makeReceipt(node, node.file, node.path);
            next.items[contentId] = { kind: "file", files };
            continue;
        }

        if (node.kind === "document") {
            const files = previous?.kind === "document" ? { ...(previous.files || {}) } : {};
            let handledFileCount = 0;
            for (const op of ops) {
                if (op.type !== "write-file" && op.type !== "rename") continue;
                const attachment = (node.attachments || []).find(
                    (candidate) => candidate.key === op.fileKey,
                );
                if (!attachment) continue;
                files[attachment.key] = makeReceipt(
                    node,
                    attachment,
                    desiredFilePath(node, attachment),
                );
                handledFileCount += 1;
            }
            if (handledFileCount > 0) {
                const currentKeys = new Set(
                    (node.attachments || []).map((attachment) => attachment.key),
                );
                for (const key of Object.keys(files)) {
                    if (!currentKeys.has(key)) delete files[key];
                }
                next.items[contentId] = {
                    kind: "document",
                    path: [...node.path],
                    files,
                };
            }
        }
    }

    return next;
}

function makeReceipt(node, file, fullPath) {
    return {
        path: [...fullPath],
        diskName: fullPath[fullPath.length - 1],
        urlKey: file.urlKey || canonicalUrlPath(file.url),
        version: normalizeVersion(node.modified),
    };
}
