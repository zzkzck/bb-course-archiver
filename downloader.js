import { BLACKBOARD_ORIGIN } from "./school.js";
import { parseFileSize } from "./size.js";

const DEFAULT_TIMEOUT_MS = 120000;

export async function executeWriteFile(courseHandle, op, { fetchImpl = fetch } = {}) {
    const blob = await fetchValidatedBlob(op.url, op.expectedSize, {
        fileName: op.fileName,
        fetchImpl,
    });
    await writeBlobAtPath(courseHandle, op.path, blob);
    return {
        type: "write-file",
        contentId: op.contentId,
        fileKey: op.fileKey || "",
        status: "succeeded",
        path: [...op.path],
        size: blob.size,
        contentType: blob.type || "",
    };
}

/**
 * Fetch a file and verify it is actually the file we asked for.
 *
 * We deliberately do not reject JSON/SVG/HTML by MIME type alone: those are
 * legitimate course files. An HTML response is treated as a login page only
 * when the expected file is not HTML. 401/403 never get here because they are
 * reported before body handling.
 */
export async function fetchValidatedBlob(
    urlValue,
    expectedSize,
    { fileName = "", fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {},
) {
    const absoluteUrl = new URL(String(urlValue || ""), BLACKBOARD_ORIGIN).toString();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
        response = await fetchImpl(absoluteUrl, {
            credentials: "include",
            redirect: "follow",
            cache: "no-store",
            signal: controller.signal,
        });
    } catch (error) {
        if (error?.name === "AbortError") {
            throw codedError(`File request timed out after ${Math.round(timeoutMs / 1000)}s.`, "TIMEOUT");
        }
        throw codedError(`File request failed: ${error?.message || error}`, "NETWORK");
    } finally {
        clearTimeout(timer);
    }

    if (response.status === 401 || response.status === 403) {
        throw codedError(
            `Blackboard refused the file request (HTTP ${response.status}). Sign in again and retry.`,
            "SESSION_EXPIRED",
        );
    }
    if (!response.ok) {
        throw codedError(`File request failed with HTTP ${response.status}.`, "HTTP_ERROR");
    }

    const contentType = normalizeContentType(response.headers.get("content-type") || "");
    if (contentType === "text/html" && !isHtmlFileName(fileName)) {
        throw codedError(
            "Blackboard returned a sign-in page instead of the file. Sign in again and retry.",
            "SESSION_EXPIRED",
        );
    }

    const blob = await response.blob();
    const size = parseFileSize(expectedSize);
    if (size !== null && blob.size !== size) {
        throw codedError(
            `File size mismatch: expected ${size} bytes, received ${blob.size}.`,
            "SIZE_MISMATCH",
        );
    }
    return blob;
}

export function isHtmlFileName(fileName) {
    return /\.(?:html?|xhtml)$/i.test(String(fileName || ""));
}

export async function writeBlobAtPath(rootHandle, fullPath, blob) {
    const directory = await getOrCreateNestedDirectory(rootHandle, fullPath.slice(0, -1));
    await writeBlob(directory, fullPath[fullPath.length - 1], blob);
}

export async function getOrCreateNestedDirectory(rootHandle, segments) {
    let current = rootHandle;
    for (const segment of segments) {
        current = await current.getDirectoryHandle(segment, { create: true });
    }
    return current;
}

export async function writeBlob(directoryHandle, fileName, blob) {
    const fileHandle = await directoryHandle.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    try {
        await writable.write(blob);
        await writable.close();
    } catch (error) {
        try {
            await writable.abort();
        } catch {
            // Keep the original write error.
        }
        throw error;
    }
}

export async function writeJson(directoryHandle, fileName, value) {
    const fileHandle = await directoryHandle.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    try {
        await writable.write(JSON.stringify(value, null, 4));
        await writable.close();
    } catch (error) {
        try {
            await writable.abort();
        } catch {
            // Keep the original write error.
        }
        throw error;
    }
}

/**
 * Rename/move using FileSystemHandle.move. The runner falls back to
 * downloading the file at its new path when this is unsupported or the old
 * path no longer exists, so a failed move can never block an item forever.
 */
export async function renamePath(rootHandle, fromPath, toPath) {
    const sourceParent = await getExistingDirectory(rootHandle, fromPath.slice(0, -1));
    const sourceName = fromPath[fromPath.length - 1];
    let handle;
    try {
        handle = await sourceParent.getDirectoryHandle(sourceName);
    } catch {
        handle = await sourceParent.getFileHandle(sourceName);
    }

    const destParent = await getOrCreateNestedDirectory(rootHandle, toPath.slice(0, -1));
    if (typeof handle.move !== "function") {
        throw codedError("This browser cannot rename archived files in place.", "RENAME_UNSUPPORTED");
    }
    await handle.move(destParent, toPath[toPath.length - 1]);
}

async function getExistingDirectory(rootHandle, segments) {
    let current = rootHandle;
    for (const segment of segments) {
        current = await current.getDirectoryHandle(segment, { create: false });
    }
    return current;
}

function normalizeContentType(value) {
    return String(value || "")
        .split(";", 1)[0]
        .trim()
        .toLowerCase();
}

function codedError(message, code) {
    const error = new Error(message);
    error.code = code;
    return error;
}
