import { attachmentKey, isAttachmentScanFailed } from "./model.js";
import { collectSelectableKeys, isSelectableItem } from "./plan.js";

export function renderTree(container, context, actions) {
    container.replaceChildren();
    for (const node of context.tree) {
        container.append(createTreeNode(node, context, actions));
    }
}

export function getNodeSelectionState(node, selectedKeys) {
    const keys = collectSelectableKeys(node);
    if (keys.length === 0) return { checked: false, indeterminate: false };
    const selectedCount = keys.filter((key) => selectedKeys.has(key)).length;
    return {
        checked: selectedCount === keys.length,
        indeterminate: selectedCount > 0 && selectedCount < keys.length,
    };
}

function createTreeNode(node, context, actions) {
    const wrapper = document.createElement("div");
    wrapper.className = "archive-tree-node";
    const attachments = node.kind === "document" ? node.attachments || [] : [];
    const children = node.children || [];
    const hasChildren = children.length > 0 || attachments.length > 0;
    const collapsed = context.collapsedIds.has(node.id);

    wrapper.append(
        createRow({
            node,
            diff: context.diff,
            selection: getNodeSelectionState(node, context.selectedKeys),
            hasChildren,
            collapsed,
            onToggle: (checked) => actions.toggleNode(node, checked),
            onDisclose: () => actions.toggleDisclosure(node),
        }),
    );

    if (hasChildren && !collapsed) {
        const group = document.createElement("div");
        group.className = "archive-tree-children";
        const entries = [
            ...attachments.map((attachment) => ({ kind: "attachment", attachment })),
            ...children.map((child) => ({ kind: "node", child })),
        ];
        entries.forEach((entry, index) => {
            const isLast = index === entries.length - 1;
            if (entry.kind === "attachment") {
                const row = createAttachmentRow(
                    node,
                    entry.attachment,
                    context.selectedKeys,
                    actions,
                );
                if (isLast) row.classList.add("is-last");
                group.append(row);
            } else {
                const childNode = createTreeNode(entry.child, context, actions);
                if (isLast) childNode.classList.add("is-last");
                group.append(childNode);
            }
        });
        wrapper.append(group);
    }
    return wrapper;
}

function createAttachmentRow(node, attachment, selectedKeys, actions) {
    const row = document.createElement("div");
    row.className = "archive-tree-row is-attachment";
    const spacer = document.createElement("span");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    const key = attachmentKey(node.id, attachment.key);
    checkbox.checked = selectedKeys.has(key);
    checkbox.addEventListener("change", () => {
        actions.toggleAttachment(node, attachment, checkbox.checked);
    });
    const title = document.createElement("span");
    title.className = "tree-item-title";
    title.textContent = attachment.fileName || attachment.diskName;
    const type = document.createElement("span");
    type.className = "tree-item-type";
    type.textContent = attachment.mimeType === "application/pdf" ? "PDF" : "Attachment";
    row.append(spacer, checkbox, title, type);
    return row;
}

function createRow({
    node,
    diff,
    selection,
    hasChildren,
    collapsed,
    onToggle,
    onDisclose,
}) {
    const selectable = isSelectableItem(node);
    const row = document.createElement("div");
    row.className = "archive-tree-row";

    const disclosure = document.createElement("button");
    disclosure.type = "button";
    disclosure.className = "tree-disclosure";
    disclosure.textContent = hasChildren ? (collapsed ? "▸" : "▾") : "";
    disclosure.disabled = !hasChildren;
    disclosure.setAttribute(
        "aria-label",
        hasChildren ? (collapsed ? "Expand" : "Collapse") : "No children",
    );
    disclosure.addEventListener("click", onDisclose);

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.disabled = !selectable;
    checkbox.checked = selection.checked;
    checkbox.indeterminate = selection.indeterminate;
    checkbox.setAttribute("aria-label", `Select ${node.title || "Untitled"}`);
    checkbox.addEventListener("change", () => onToggle(checkbox.checked));

    const title = document.createElement("span");
    title.className = "tree-item-title";
    title.textContent = node.title || "Untitled";

    const badge = document.createElement("span");
    const badgeInfo = getBadgeInfo(node, diff.states.get(node.id));
    badge.className = `tree-diff-badge ${badgeInfo.className}`;
    badge.textContent = badgeInfo.text;

    const type = document.createElement("span");
    type.className = `tree-item-type ${selectable ? "" : "is-skipped"}`;
    type.textContent = getItemLabel(node);

    row.append(disclosure, checkbox, title, badge, type);
    return row;
}

function getBadgeInfo(node, state) {
    if (node.kind === "other") return { text: "Skipped", className: "is-skipped" };
    if (state?.scanFailed || isAttachmentScanFailed(node)) {
        return { text: "Scan failed", className: "is-skipped" };
    }
    if (node.kind === "document" && (node.attachments || []).length === 0) {
        return { text: "No files", className: "is-skipped" };
    }
    if (node.kind === "file" && !node.file?.url) {
        return { text: "Missing URL", className: "is-skipped" };
    }
    const labels = {
        added: "New",
        modified: "Modified",
        moved: "Moved",
        unchanged: "Unchanged",
    };
    const status = state?.status || "unchanged";
    return { text: labels[status] || "New", className: `is-${status}` };
}

function getItemLabel(node) {
    if (node.kind === "folder") return "Folder";
    if (node.kind === "file") {
        return node.file?.mimeType === "application/pdf" ? "PDF" : "File";
    }
    if (node.kind === "document") {
        if (isAttachmentScanFailed(node)) return "Document — scan failed";
        const count = (node.attachments || []).length;
        if (count === 0) return "Document — no files";
        return count === 1 ? "Document · 1 file" : `Document · ${count} files`;
    }
    return `${node.otherLabel || "Unsupported"} — not included`;
}
