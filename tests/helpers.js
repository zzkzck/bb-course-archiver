import { buildArchiveDiff } from "../diff.js";
import {
    annotateTree,
    canonicalUrlPath,
    isAttachmentScanFailed,
} from "../model.js";
import { buildArchivePlan, selectChangedKeys } from "../plan.js";
import { applyArchiveResults, createEmptyState } from "../state.js";

export function fileNode(id, options = {}) {
    const {
        title = id,
        fileName = `${id}.pdf`,
        key = `xid-${id}_1`,
        modified = 1000,
        url = `/bbcswebdav/pid-${id}-dt-content-rid-1_1/xid-${id}_1`,
        size = 100,
        position = 0,
        mimeType = "application/pdf",
    } = options;
    return {
        id,
        parentId: "ROOT",
        kind: "file",
        title,
        modified,
        position,
        path: [],
        file: {
            key,
            xid: key.startsWith("xid-") ? key : "",
            fileName,
            mimeType,
            size,
            url,
            urlKey: canonicalUrlPath(url),
        },
        children: [],
    };
}

export function attachment(fileName, key, options = {}) {
    const url = options.url || `/bbcswebdav/pid-${key}-dt-content-rid-1_1/xid-${key}_1`;
    return {
        key,
        xid: key,
        fileName,
        mimeType: options.mimeType ?? "application/pdf",
        size: options.size ?? null,
        url,
        urlKey: canonicalUrlPath(url),
        ...options,
    };
}

export function documentNode(id, options = {}) {
    const {
        title = id,
        attachments = [],
        modified = 1000,
        position = 0,
        scanFailed = false,
    } = options;
    return {
        id,
        parentId: "ROOT",
        kind: "document",
        title,
        modified,
        position,
        path: [],
        attachments,
        attachmentScan: scanFailed
            ? { status: "failed", error: "boom" }
            : { status: "succeeded", error: "" },
        children: [],
    };
}

export function folderNode(id, title, children = [], options = {}) {
    return {
        id,
        parentId: "ROOT",
        kind: "folder",
        title,
        modified: options.modified ?? 1000,
        position: options.position ?? 0,
        path: [],
        children,
    };
}

export function otherNode(id, title, label = "External link") {
    return {
        id,
        parentId: "ROOT",
        kind: "other",
        title,
        otherLabel: label,
        modified: 1000,
        position: 0,
        path: [],
        children: [],
    };
}

export function annotate(tree, state = null) {
    return annotateTree(structuredClone(tree), state);
}

export function receiptForFile(node) {
    return {
        path: [...node.path],
        diskName: node.path[node.path.length - 1],
        urlKey: canonicalUrlPath(node.file.url),
        version: node.modified,
    };
}

export function receiptForAttachment(node, attach) {
    const path = [...node.path, attach.diskName];
    return {
        path,
        diskName: attach.diskName,
        urlKey: canonicalUrlPath(attach.url),
        version: node.modified,
    };
}

export function stateFromTree(tree) {
    const state = createEmptyState("test");
    visit(tree, (node) => {
        if (node.kind === "folder") {
            state.items[node.id] = {
                kind: "folder",
                path: [...node.path],
                version: node.modified,
            };
        } else if (node.kind === "file" && node.file?.url) {
            state.items[node.id] = {
                kind: "file",
                files: { [node.file.key]: receiptForFile(node) },
            };
        } else if (
            node.kind === "document" &&
            !isAttachmentScanFailed(node) &&
            (node.attachments || []).length > 0
        ) {
            state.items[node.id] = {
                kind: "document",
                path: [...node.path],
                files: Object.fromEntries(
                    node.attachments.map((attach) => {
                        return [attach.key, receiptForAttachment(node, attach)];
                    }),
                ),
            };
        }
    });
    return state;
}

export function visit(nodes, fn) {
    for (const node of nodes || []) {
        fn(node);
        visit(node.children, fn);
    }
}

export function planFor(tree, state, selectedKeys = null) {
    const diff = buildArchiveDiff(tree, state);
    const keys = selectedKeys || selectChangedKeys(tree, diff);
    const plan = buildArchivePlan({
        tree,
        selectedKeys: keys,
        state,
        courseId: "course",
    });
    return { diff, keys, plan };
}

export function successResults(plan) {
    return plan.map((op) => ({
        type: op.type,
        contentId: op.contentId,
        fileKey: op.fileKey || "",
        status: "succeeded",
        path: op.path ? [...op.path] : [...op.to],
        size: 1,
    }));
}

export function archiveSelected(tree, state, selectedKeys = null) {
    const { diff, keys, plan } = planFor(tree, state, selectedKeys);
    const results = successResults(plan);
    const nextState = applyArchiveResults({ state, tree, plan, results });
    return { diff, keys, plan, results, nextState };
}
