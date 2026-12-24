import { BLACKBOARD_ORIGIN } from "./school.js";
import {
    asciiIdentity,
    attachmentDiskName,
    buildSafePathSegment,
    fileDiskName,
    makeSiblingSafeName,
    pathKey,
} from "./names.js";

export function canonicalUrlPath(url) {
    const value = String(url || "");
    if (!value) return "";
    try {
        return new URL(value, BLACKBOARD_ORIGIN).pathname;
    } catch {
        return value.split(/[?#]/, 1)[0];
    }
}

export function normalizeVersion(value) {
    return value === null || value === undefined || value === "" || value === 0
        ? null
        : value;
}

export function versionsEqual(left, right) {
    const a = normalizeVersion(left);
    const b = normalizeVersion(right);
    if (a === null && b === null) return true;
    return a !== null && b !== null && String(a) === String(b);
}

export function makeFileKey({ xid, url, fallback }) {
    return String(xid || "") || canonicalUrlPath(url) || String(fallback || "");
}

export function attachmentKey(contentId, fileKey) {
    return `${contentId}::${fileKey}`;
}

export function isAttachmentScanFailed(node) {
    return node?.kind === "document" && node.attachmentScan?.status === "failed";
}

export function walkTree(nodes, visit) {
    for (const node of nodes || []) {
        visit(node);
        if (node.children?.length) walkTree(node.children, visit);
    }
}

export function indexTree(tree) {
    const map = new Map();
    walkTree(tree, (node) => map.set(node.id, node));
    return map;
}

export function collectArchiveableNodes(tree) {
    const nodes = [];
    walkTree(tree, (node) => {
        if (node.kind !== "other") nodes.push(node);
    });
    return nodes;
}

export function desiredFilePath(node, attachment) {
    if (node.kind === "file") return [...node.path];
    return [...node.path, attachment.diskName];
}

/**
 * Give every node a safe path. Path uniqueness is per directory. Existing
 * receipts in `previousState` reserve their old file paths so a new item
 * cannot silently overwrite a file the user still has.
 */
export function annotateTree(tree, previousState = null) {
    annotateNodes(tree, []);
    if (previousState?.items && Object.keys(previousState.items).length > 0) {
        avoidHistoricalPathCollisions(tree, previousState);
    }
    return tree;
}

function annotateNodes(nodes, parentPath) {
    const usedNames = new Set();
    for (const node of nodes || []) {
        const fallback = asciiIdentity(node.id, "Item");
        const preferred =
            node.kind === "file"
                ? fileDiskName(
                      node.title,
                      node.file?.fileName,
                      node.file?.xid || fallback,
                  )
                : buildSafePathSegment(node.title, fallback);
        const name = makeSiblingSafeName(preferred, node.id, usedNames);
        node.path = [...parentPath, name];

        if (node.kind === "file" && node.file) {
            node.file.diskName = name;
        }
        if (node.kind === "document") {
            node.attachments = uniqueAttachmentNames(node.attachments || []);
        }
        if (node.children?.length) {
            annotateNodes(node.children, node.path);
        }
    }
}

function uniqueAttachmentNames(attachments) {
    const usedNames = new Set();
    return attachments.map((attachment, index) => {
        const fallback = asciiIdentity(attachment.key, `Attachment-${index + 1}`);
        const preferred = attachmentDiskName(attachment.fileName, fallback);
        const diskName = makeSiblingSafeName(
            preferred,
            attachment.key || String(index + 1),
            usedNames,
        );
        return { ...attachment, diskName };
    });
}

function avoidHistoricalPathCollisions(tree, state) {
    const oldOwners = new Map();
    for (const [contentId, record] of Object.entries(state.items || {})) {
        for (const [fileKey, receipt] of Object.entries(record.files || {})) {
            if (!Array.isArray(receipt.path)) continue;
            oldOwners.set(pathKey(receipt.path), ownerKey(contentId, fileKey));
        }
    }
    if (oldOwners.size === 0) return;

    const entries = [];
    walkTree(tree, (node) => {
        if (node.kind === "file" && node.file?.key) {
            entries.push({
                owner: ownerKey(node.id, node.file.key),
                identity: node.file.key,
                getPath: () => node.path,
                setPath: (path) => {
                    node.path = path;
                    node.file.diskName = path[path.length - 1];
                },
            });
        } else if (node.kind === "document") {
            for (const attachment of node.attachments || []) {
                entries.push({
                    owner: ownerKey(node.id, attachment.key),
                    identity: attachment.key,
                    getPath: () => [...node.path, attachment.diskName],
                    setPath: (path) => {
                        attachment.diskName = path[path.length - 1];
                    },
                });
            }
        }
    });

    const usedByDir = new Map();
    function usedIn(dir) {
        const key = pathKey(dir);
        if (!usedByDir.has(key)) usedByDir.set(key, new Set());
        return usedByDir.get(key);
    }
    for (const entry of entries) {
        const path = entry.getPath();
        usedIn(path.slice(0, -1)).add(path[path.length - 1]);
    }
    for (const oldPath of oldOwners.keys()) {
        const parts = oldPath.split("\u0000");
        usedIn(parts.slice(0, -1)).add(parts[parts.length - 1]);
    }

    for (const entry of entries) {
        const path = entry.getPath();
        const oldOwner = oldOwners.get(pathKey(path));
        if (!oldOwner || oldOwner === entry.owner) continue;

        const dir = path.slice(0, -1);
        const used = usedIn(dir);
       const newName = makeSiblingSafeName(path[path.length - 1], entry.identity, used);
        const nextPath = [...dir, newName];
        entry.setPath(nextPath);
        used.add(newName);
    }
}

function ownerKey(contentId, fileKey) {
    return `${contentId}\u0000${fileKey}`;
}
