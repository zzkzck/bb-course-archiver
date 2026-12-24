import {
    canonicalUrlPath,
    collectArchiveableNodes,
    desiredFilePath,
    isAttachmentScanFailed,
    versionsEqual,
    walkTree,
} from "./model.js";
import { pathsEqual } from "./names.js";

export function buildArchiveDiff(tree, courseState = null) {
    const previousItems = courseState?.items || {};
    const states = new Map();
    const summary = { added: 0, modified: 0, moved: 0, unchanged: 0, removed: 0 };

    for (const node of collectArchiveableNodes(tree)) {
        const previous = previousItems[node.id];
        const state = classifyNode(node, previous);
        states.set(node.id, state);
        summary[state.status] += 1;
    }

    const removed = [];
    for (const [contentId, previous] of Object.entries(previousItems)) {
        const node = findNode(tree, contentId);
        if (!node) removed.push({ id: contentId, kind: previous.kind });
    }
    summary.removed = removed.length;

    return { states, removed, summary };
}

function classifyNode(node, previous) {
    if (node.kind === "folder") return classifyFolder(node, previous);
    if (node.kind === "file") return classifyFile(node, previous);
    if (node.kind === "document") return classifyDocument(node, previous);
    return { status: "unchanged" };
}

function classifyFolder(node, previous) {
    const pathChanged = Boolean(previous) && !pathsEqual(previous.path || [], node.path || []);
    if (!previous || previous.kind !== "folder") {
        return { status: "added", changedFiles: [], pathChanged };
    }
    if (pathChanged) return { status: "moved", changedFiles: [], pathChanged };
    return { status: "unchanged", changedFiles: [], pathChanged };
}

function classifyFile(node, previous) {
    if (node.kind === "file" && !node.file?.url) {
        return { status: "unchanged", changedFiles: [], missingUrl: true };
    }
    const receipt = previous?.files?.[node.file.key];
    if (!previous || previous.kind !== "file" || !receipt) {
        return { status: "added", changedFiles: [node.file.key], pathChanged: false };
    }
    const sameContent =
        versionsEqual(receipt.version, node.modified) &&
        receipt.urlKey === canonicalUrlPath(node.file.url) &&
        receipt.diskName === node.file.diskName;
    if (!sameContent) {
        return { status: "modified", changedFiles: [node.file.key], pathChanged: false };
    }
    if (!pathsEqual(receipt.path || [], node.path || [])) {
        return { status: "moved", changedFiles: [], pathChanged: true };
    }
    return { status: "unchanged", changedFiles: [], pathChanged: false };
}

function classifyDocument(node, previous) {
    if (isAttachmentScanFailed(node)) {
        return {
            status: previous ? "unchanged" : "added",
            scanFailed: true,
            changedFiles: [],
            pathChangedFiles: [],
            removedFiles: [],
            pathChanged: false,
        };
    }

    const attachments = node.attachments || [];
    if (attachments.length === 0) {
        return {
            status: "unchanged",
            noFiles: true,
            changedFiles: [],
            pathChangedFiles: [],
            removedFiles: Object.keys(previous?.files || {}),
            pathChanged: false,
        };
    }

    if (!previous || previous.kind !== "document" || !previous.files) {
        return {
            status: "added",
            changedFiles: attachments.map((attachment) => attachment.key),
            pathChangedFiles: [],
            removedFiles: [],
            pathChanged: false,
        };
    }

    const previousFiles = previous.files || {};
    const changedFiles = [];
    const pathChangedFiles = [];
    const removedFiles = [];
    const currentKeys = new Set();

    for (const attachment of attachments) {
        currentKeys.add(attachment.key);
        const receipt = previousFiles[attachment.key];
        if (!receipt) {
            changedFiles.push(attachment.key);
            continue;
        }
        // Deliberately ignore the parent document's modifiedDate here: a text
        // edit changes it but must not re-download every attachment. The link
        // (xid/url path + disk name) identifies the attachment itself.
        const sameContent =
            receipt.urlKey === (attachment.urlKey || canonicalUrlPath(attachment.url)) &&
            receipt.diskName === attachment.diskName;
        if (!sameContent) {
            changedFiles.push(attachment.key);
            continue;
        }
        if (!pathsEqual(receipt.path || [], desiredFilePath(node, attachment))) {
            pathChangedFiles.push(attachment.key);
        }
    }

    for (const key of Object.keys(previousFiles)) {
        if (!currentKeys.has(key)) {
            removedFiles.push(key);
        }
    }

    if (changedFiles.length > 0) {
        return {
            status: "modified",
            changedFiles,
            pathChangedFiles,
            removedFiles,
            pathChanged: pathChangedFiles.length > 0,
        };
    }
    if (pathChangedFiles.length > 0) {
        return {
            status: "moved",
            changedFiles: [],
            pathChangedFiles,
            removedFiles,
            pathChanged: true,
        };
    }
    return {
        status: "unchanged",
        changedFiles: [],
        pathChangedFiles: [],
        removedFiles,
        pathChanged: false,
    };
}

function findNode(tree, contentId) {
    let found = null;
    walkTree(tree, (node) => {
        if (node.id === contentId) found = node;
    });
    return found;
}
