import {
    attachmentKey,
    canonicalUrlPath,
    desiredFilePath,
    isAttachmentScanFailed,
    versionsEqual,
} from "./model.js";
import { pathsEqual } from "./names.js";

const CHANGED_STATUSES = new Set(["added", "modified", "moved"]);

export function isSelectableItem(node) {
    if (!node) return false;
    if (node.kind === "folder") return true;
    if (node.kind === "file") return Boolean(node.file?.url);
    if (node.kind === "document") {
        if (isAttachmentScanFailed(node)) return false;
        return (node.attachments || []).length > 0;
    }
    return false;
}

export function collectSelectableKeys(node) {
    const keys = [];
    collectLeafKeys(node, keys);
    return keys;
}

/**
 * Selection keys are leaves only: a file id, an attachment key, or a folder id
 * when that folder contains no selectable descendant (an "empty" folder).
 * Container checkboxes are derived from these leaves, so toggling one
 * attachment can never leave a document stuck in a half-selected state.
 */
function collectLeafKeys(node, keys) {
    if (!node) return;
    const before = keys.length;
    if (node.kind === "file") {
        if (isSelectableItem(node)) keys.push(node.id);
        return;
    }
    if (node.kind === "document" && isSelectableItem(node)) {
        for (const attachment of node.attachments || []) {
            keys.push(attachmentKey(node.id, attachment.key));
        }
    }
    for (const child of node.children || []) collectLeafKeys(child, keys);
    if (node.kind === "folder" && keys.length === before) keys.push(node.id);
}

export function selectChangedKeys(tree, diff) {
    const selected = new Set();
    visitChanged(tree, diff, selected);
    return selected;
}

function visitChanged(nodes, diff, selected) {
    for (const node of nodes || []) {
        const state = diff.states.get(node.id);
        if (state?.scanFailed) {
            visitChanged(node.children, diff, selected);
            continue;
        }
        if (node.kind === "folder") {
            const keys = collectSelectableKeys(node);
            if (
                CHANGED_STATUSES.has(state?.status) &&
                keys.length === 1 &&
                keys[0] === node.id
            ) {
                // An empty folder has no leaf other than itself.
                selected.add(node.id);
            }
            visitChanged(node.children, diff, selected);
            continue;
        }
        if (node.kind === "file") {
            if (isSelectableItem(node) && CHANGED_STATUSES.has(state?.status)) {
                selected.add(node.id);
            }
            continue;
        }
        if (node.kind === "document") {
            if (isSelectableItem(node)) {
                if (state?.status === "added") {
                    for (const attachment of node.attachments || []) {
                        selected.add(attachmentKey(node.id, attachment.key));
                    }
                } else if (state?.status === "modified") {
                    for (const fileKey of [
                        ...(state.changedFiles || []),
                        ...(state.pathChangedFiles || []),
                    ]) {
                        selected.add(attachmentKey(node.id, fileKey));
                    }
                } else if (state?.status === "moved") {
                    for (const fileKey of state.pathChangedFiles || []) {
                        selected.add(attachmentKey(node.id, fileKey));
                    }
                }
            }
        }
        visitChanged(node.children, diff, selected);
    }
}

export function buildArchivePlan({ tree, selectedKeys, state = null, courseId = "" }) {
    const ops = [];
    for (const node of tree || []) visitNode(node, { ops, selectedKeys, state });
    return orderOps(ops);
}

function visitNode(node, context) {
    const beforeChildren = context.ops.length;
    for (const child of node.children || []) visitNode(child, context);
    const childOps = context.ops.length - beforeChildren;

    if (node.kind === "other") return;

    if (node.kind === "folder") {
        if (context.selectedKeys.has(node.id) || childOps > 0) {
            context.ops.push(ensureDirOp(node));
        }
        return;
    }

    if (node.kind === "file") {
        if (!context.selectedKeys.has(node.id) || !isSelectableItem(node)) return;
        context.ops.push(fileWriteOrRename(node, context.state));
        return;
    }

    if (node.kind === "document") {
        if (isAttachmentScanFailed(node)) return;
        const chosen = chosenAttachments(node, context.selectedKeys);
        if (chosen.length === 0) {
            if (childOps > 0) context.ops.push(ensureDirOp(node));
            return;
        }
        context.ops.push(ensureDirOp(node));
        for (const attachment of chosen) {
            if (!attachment.url) continue;
            context.ops.push(attachmentWriteOrRename(node, attachment, context.state));
        }
    }
}

function chosenAttachments(node, selectedKeys) {
    const attachments = node.attachments || [];
    return attachments.filter((attachment) =>
        selectedKeys.has(attachmentKey(node.id, attachment.key)),
    );
}

function previousReceipt(state, contentId, fileKey) {
    return state?.items?.[contentId]?.files?.[fileKey] || null;
}

function fileWriteOrRename(node, state) {
    const file = node.file;
    const receipt = previousReceipt(state, node.id, file.key);
    if (sameFileContent(receipt, node.modified, file, node.file.diskName) &&
        receipt &&
        !pathsEqual(receipt.path, node.path)) {
        return renameOp(node, file, receipt.path, node.path);
    }
    return writeOp(node, file, node.path);
}

function attachmentWriteOrRename(node, attachment, state) {
    const desiredPath = desiredFilePath(node, attachment);
    const receipt = previousReceipt(state, node.id, attachment.key);
    if (sameAttachmentContent(receipt, attachment, attachment.diskName) &&
        receipt &&
        !pathsEqual(receipt.path, desiredPath)) {
        return renameOp(node, attachment, receipt.path, desiredPath);
    }
    return writeOp(node, attachment, desiredPath);
}

function sameFileContent(receipt, version, file, diskName) {
    return Boolean(
        receipt &&
            versionsEqual(receipt.version, version) &&
            receipt.urlKey === canonicalUrlPath(file.url) &&
            receipt.diskName === diskName,
    );
}

/**
 * A document's own modifiedDate covers the whole rich-text body. Editing text
 * must not force every attachment to be downloaded again, so attachment
 * receipts are compared by the file link itself (xid/url path and disk name).
 * A replaced upload gets a new xid/url in Blackboard, which is detected here.
 */
function sameAttachmentContent(receipt, attachment, diskName) {
    return Boolean(
        receipt &&
            receipt.urlKey === canonicalUrlPath(attachment.url) &&
            receipt.diskName === diskName,
    );
}

function ensureDirOp(node) {
    return {
        type: "ensure-dir",
        contentId: node.id,
        path: [...node.path],
    };
}

function writeOp(node, file, path) {
    return {
        type: "write-file",
        contentId: node.id,
        fileKey: file.key,
        path: [...path],
        url: file.url || "",
        mimeType: file.mimeType || "",
        fileName: file.fileName || file.diskName || path[path.length - 1] || "",
        expectedSize: file.size ?? null,
    };
}

function renameOp(node, file, from, to) {
    return {
        type: "rename",
        contentId: node.id,
        fileKey: file.key,
        from: [...from],
        to: [...to],
        path: [...to],
        url: file.url || "",
        mimeType: file.mimeType || "",
        fileName: file.fileName || file.diskName || to[to.length - 1] || "",
        expectedSize: file.size ?? null,
    };
}

function orderOps(ops) {
    const rank = { "ensure-dir": 0, rename: 1, "write-file": 2 };
    return ops
        .map((op, index) => ({ op, index }))
        .sort((left, right) => {
            const rankDelta = (rank[left.op.type] ?? 9) - (rank[right.op.type] ?? 9);
            if (rankDelta !== 0) return rankDelta;
            const leftPath = (left.op.to || left.op.path || []).length;
            const rightPath = (right.op.to || right.op.path || []).length;
            if (leftPath !== rightPath) return leftPath - rightPath;
            return left.index - right.index;
        })
        .map((entry) => entry.op);
}

export function summarizePlan(plan) {
    return {
        writeCount: plan.filter((op) => op.type === "write-file").length,
        renameCount: plan.filter((op) => op.type === "rename").length,
        deleteCount: 0,
        dirCount: plan.filter((op) => op.type === "ensure-dir").length,
    };
}

export { CHANGED_STATUSES };
