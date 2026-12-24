import {
    executeWriteFile,
    getOrCreateNestedDirectory,
    renamePath,
    writeJson,
} from "./downloader.js";
import { pathKey } from "./names.js";

const WRITE_CONCURRENCY = 3;
const REPORT_VERSION = 5;

/**
 * Execute one archive plan. Results are returned in plan order so the caller
 * can advance state with `applyArchiveResults` without relying on timing or
 * the order concurrent downloads happened to finish.
 */
export async function archiveCourse({
    archiveRootHandle,
    directoryName,
    snapshot,
    plan,
    onProgress,
}) {
    const report = createReport(snapshot, directoryName, plan.length);
    const courseHandle = await archiveRootHandle.getDirectoryHandle(directoryName, {
        create: true,
    });
    const controlHandle = await getOrCreateNestedDirectory(courseHandle, [".bb"]);
    await writeJson(controlHandle, "course.json", {
        courseId: snapshot.course.courseId,
        title: snapshot.course.title,
        url: snapshot.course.url,
        directoryName,
        deletePolicy: "keep",
    });
    await writeJson(controlHandle, "last-report.json", report);

    const results = new Array(plan.length);
    let completed = 0;
    let sessionExpired = false;

    const run = async (op, index, forceDownload = false) => {
        let result;
        if (sessionExpired && (op.type === "write-file" || forceDownload)) {
            result = failedResult(op, sessionError());
        } else {
            try {
                result = await processOp(
                    courseHandle,
                    op,
                    () => sessionExpired,
                    forceDownload,
                );
            } catch (error) {
                if (error?.code === "SESSION_EXPIRED") sessionExpired = true;
                result = failedResult(op, error);
            }
        }
        results[index] = result;
        completed += 1;
        onProgress?.({ completed, total: plan.length, op, index });
        return result;
    };

    const byType = { "ensure-dir": [], rename: [], "write-file": [] };
    plan.forEach((op, index) => {
        const group = byType[op.type];
        if (!group) throw new Error(`Unknown operation ${op.type}.`);
        group.push({ op, index });
    });

    for (const entry of byType["ensure-dir"]) await run(entry.op, entry.index);
    const conflictingRenames = findConflictingRenames(byType.rename);
    for (const entry of byType.rename) {
        await run(entry.op, entry.index, conflictingRenames.has(entry.index));
    }
    await runPool(byType["write-file"], WRITE_CONCURRENCY, (entry) =>
        run(entry.op, entry.index),
    );

    for (const result of results) updateSummary(report.summary, result);
    report.results = results;
    report.completedAt = new Date().toISOString();
    report.status = report.summary.failedOpCount > 0 ? "completed-with-errors" : "completed";
    if (sessionExpired) report.sessionExpired = true;

    try {
        await writeJson(controlHandle, "last-report.json", report);
    } catch (error) {
        // Files are already written. Do not discard the result/state update
        // just because the optional report copy could not be saved.
        console.warn("Could not save the final archive report:", error);
    }
    onProgress?.({ completed: plan.length, total: plan.length, op: null });
    return report;
}

async function processOp(courseHandle, op, isSessionExpired, forceDownload = false) {
    if (op.type === "ensure-dir") {
        await getOrCreateNestedDirectory(courseHandle, op.path);
        return {
            type: "ensure-dir",
            contentId: op.contentId,
            status: "succeeded",
            path: [...op.path],
        };
    }

    if (op.type === "write-file") {
        return executeWriteFile(courseHandle, op);
    }

    if (op.type === "rename") {
        // A rename chain or swap can make a destination that is still another
        // item's source. Writing from the cloud (and keeping the old file) is
        // the only safe option for those paths.
        if (forceDownload) return fallbackDownload(courseHandle, op, true);
        try {
            await renamePath(courseHandle, op.from, op.to);
            return {
                type: "rename",
                contentId: op.contentId,
                fileKey: op.fileKey || "",
                status: "succeeded",
                from: [...op.from],
                path: [...op.to],
            };
        } catch (renameError) {
            if (!op.url) throw renameError;
            if (isSessionExpired()) throw sessionError();
            // Any failed move (unsupported, old source missing, conflict) is
            // recoverable by downloading the file at its new path. The old
            // local copy is kept because this archiver never deletes.
            return fallbackDownload(courseHandle, op, false);
        }
    }

    throw new Error(`Unknown operation ${op.type}.`);
}

async function fallbackDownload(courseHandle, op, fromConflict) {
    const writeResult = await executeWriteFile(courseHandle, {
        ...op,
        type: "write-file",
        path: op.to,
    });
    return {
        ...writeResult,
        fallbackFromRename: true,
        ...(fromConflict ? { conflictFallback: true } : {}),
    };
}

/**
 * Rename ops whose from/to paths appear in another rename op are unsafe to
 * execute in place: a swap or chain could overwrite a file that is still the
 * source of another move. Mark every path that participates in such a
 * relationship and let the runner re-download it instead.
 */
function findConflictingRenames(renameEntries) {
    const counts = new Map();
    for (const { op } of renameEntries) {
        for (const path of [op.from, op.to]) {
            const key = pathKey(path);
            counts.set(key, (counts.get(key) || 0) + 1);
        }
    }
    const conflict = new Set();
    for (const { op, index } of renameEntries) {
        if (
            (counts.get(pathKey(op.from)) || 0) > 1 ||
            (counts.get(pathKey(op.to)) || 0) > 1
        ) {
            conflict.add(index);
        }
    }
    return conflict;
}

function createReport(snapshot, directoryName, selectedOpCount) {
    return {
        archiveReportVersion: REPORT_VERSION,
        operation: "archive-selected-content",
        status: "running",
        startedAt: new Date().toISOString(),
        completedAt: "",
        deletePolicy: "keep",
        course: {
            courseId: snapshot.course?.courseId || "",
            title: snapshot.course?.title || "",
            directoryName,
        },
        summary: {
            selectedOpCount,
            processedOpCount: 0,
            directoryCount: 0,
            downloadedFileCount: 0,
            fallbackDownloadCount: 0,
            renamedCount: 0,
            deletedCount: 0,
            failedOpCount: 0,
            downloadedByteCount: 0,
        },
        results: [],
    };
}

function updateSummary(summary, result) {
    summary.processedOpCount += 1;
    if (result.status === "failed") {
        summary.failedOpCount += 1;
        return;
    }
    if (result.type === "ensure-dir") {
        summary.directoryCount += 1;
    } else if (result.type === "write-file") {
        summary.downloadedFileCount += 1;
        summary.downloadedByteCount += result.size || 0;
        if (result.fallbackFromRename) summary.fallbackDownloadCount += 1;
    } else if (result.type === "rename") {
        summary.renamedCount += 1;
    }
}

function failedResult(op, error) {
    return {
        type: op.type,
        contentId: op.contentId,
        fileKey: op.fileKey || "",
        status: "failed",
        path: op.path ? [...op.path] : op.to ? [...op.to] : [],
        error: {
            name: error?.name || "Error",
            message: error?.message || String(error),
            code: error?.code || "",
        },
    };
}

function sessionError() {
    const error = new Error("Blackboard session expired. Sign in again and retry.");
    error.code = "SESSION_EXPIRED";
    return error;
}

async function runPool(entries, limit, worker) {
    if (entries.length === 0) return;
    let nextIndex = 0;
    async function run() {
        while (nextIndex < entries.length) {
            const index = nextIndex;
            nextIndex += 1;
            await worker(entries[index]);
        }
    }
    await Promise.all(Array.from({ length: Math.min(limit, entries.length) }, run));
}
