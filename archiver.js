import { DEMO_SNAPSHOT, DEMO_STATE } from "./demo-course.js";
import { buildArchiveDiff } from "./diff.js";
import { getOrCreateNestedDirectory, writeJson } from "./downloader.js";
import {
    annotateTree,
    attachmentKey,
    walkTree,
} from "./model.js";
import {
    buildCourseDirectoryName,
    cleanCourseTitle,
} from "./names.js";
import {
    buildArchivePlan,
    collectSelectableKeys,
    selectChangedKeys,
    summarizePlan,
} from "./plan.js";
import {
    forgetArchiveRoot,
    loadArchiveRoot,
    loadCourseState,
    saveArchiveRoot,
    saveCourseState,
} from "./repository.js";
import { archiveCourse } from "./runner.js";
import { SNAPSHOT_VERSION } from "./scanner.js";
import { snapshotStorageKey } from "./school.js";
import {
    applyArchiveResults,
    createEmptyState,
    restoreStateFromArchiveRoot,
} from "./state.js";
import { renderTree } from "./tree-view.js";

const params = new URLSearchParams(location.search);
const DEMO = params.get("demo") === "1" || typeof chrome === "undefined" || !chrome?.storage;
const courseId = params.get("courseId") || (DEMO ? DEMO_SNAPSHOT.course.courseId : "");

const connectButton = document.getElementById("connectFolderButton");
const grantButton = document.getElementById("grantAccessButton");
const forgetButton = document.getElementById("forgetFolderButton");
const archiveButton = document.getElementById("archiveCourseButton");
const selectAllButton = document.getElementById("selectAllButton");
const clearButton = document.getElementById("clearSelectionButton");
const statusText = document.getElementById("statusText");
const statusPanel = document.querySelector(".archiver-status");
const treeContainer = document.getElementById("courseTree");
const courseTitle = document.getElementById("courseTitle");
const courseSummary = document.getElementById("courseSummary");
const archiveRootName = document.getElementById("archiveRootName");
const archiveRootHint = document.getElementById("archiveRootHint");
const selectionSummary = document.getElementById("selectionSummary");
const selectionHint = document.getElementById("selectionHint");
const resultPanel = document.getElementById("resultPanel");
const resultHeading = document.getElementById("resultHeading");
const resultSummary = document.getElementById("resultSummary");
const failedSummary = document.getElementById("failedSummary");
const technicalOutput = document.getElementById("technicalOutput");
const copyDetailsButton = document.getElementById("copyDetailsButton");
const warningPanel = document.getElementById("warningPanel");
const warningHeading = document.getElementById("warningHeading");
const warningSummary = document.getElementById("warningSummary");
const removedPanel = document.getElementById("removedPanel");
const removedHeading = document.getElementById("removedHeading");
const removedSummary = document.getElementById("removedSummary");

let snapshot = null;
let annotatedTree = [];
let courseState = null;
let archiveDiff = null;
let rootHandle = null;
let rootId = null;
let rootPermission = "unknown";
let isBusy = false;
const selectedKeys = new Set();
const collapsedIds = new Set();

connectButton.addEventListener("click", connectRoot);
grantButton?.addEventListener("click", grantRoot);
forgetButton.addEventListener("click", forgetRoot);
archiveButton.addEventListener("click", archiveSelection);
selectAllButton.addEventListener("click", selectAllAvailable);
clearButton.addEventListener("click", clearSelection);
copyDetailsButton?.addEventListener("click", copyDetails);
initialize();

async function initialize() {
    setBusy(true);
    try {
        await restoreRoot();
    } catch (error) {
        console.error(error);
    }
    try {
        await loadSnapshot();
    } catch (error) {
        console.error(error);
        setStatus("The course scan could not be loaded. Scan the course again.", "error");
        setBusy(false);
        return;
    }
    try {
        courseState = DEMO
            ? DEMO_STATE
            : rootId
              ? await loadCourseState(rootId, courseId)
              : null;
    } catch (error) {
        console.error(error);
        courseState = null;
    }
    if (!DEMO && !courseState) {
        await tryRestoreStateFromDisk();
    }
    rebuildDerivedState();
    renderWorkspace();
    setStatus(
        DEMO
            ? "Demo workspace — folder picking is disabled here."
            : rootHandle && rootPermission === "granted"
              ? "Choose the content to archive. Local files are never deleted."
              : rootHandle
                ? "Folder remembered, permission required."
                : "Choose an archive folder to continue.",
    );
    setBusy(false);
}

async function loadSnapshot() {
    if (DEMO) {
        snapshot = DEMO_SNAPSHOT;
        return;
    }
    if (!courseId) throw new Error("Missing course identifier.");
    const key = snapshotStorageKey(courseId);
    const values = await chrome.storage.session.get(key);
    const value = values[key];
    if (!value || value.course?.courseId !== courseId || !Array.isArray(value.tree)) {
        throw new Error("Invalid course snapshot.");
    }
    if (value.snapshotVersion !== SNAPSHOT_VERSION) {
        throw new Error("The saved scan is from an older version. Scan the course again.");
    }
    snapshot = value;
}

/**
 * Paths are derived here, not in the scanner, because naming must know the
 * previous state's reserved paths. Every rebuild starts from the untouched
 * snapshot tree.
 */
function rebuildDerivedState() {
    annotatedTree = annotateTree(structuredClone(snapshot.tree), courseState);
    archiveDiff = buildArchiveDiff(annotatedTree, courseState);
    selectedKeys.clear();
    for (const key of selectChangedKeys(annotatedTree, archiveDiff)) {
        selectedKeys.add(key);
    }
    collapsedIds.clear();
}

function renderWorkspace() {
    courseTitle.textContent = cleanCourseTitle(
        snapshot.course?.title || "Blackboard Course",
    );
    const diff = archiveDiff.summary;
    courseSummary.textContent = courseState
        ? `${diff.added} new, ${diff.modified} modified, ${diff.moved} moved, ${diff.unchanged} unchanged, ${diff.removed} removed`
        : `${countArchiveable()} course items · First archive`;
    renderRoot();
    renderWarnings();
    renderRemoved();
    renderTreeRows();
    renderSelectionSummary();
    refreshButtons();
}

function countArchiveable() {
    let count = 0;
    walkTree(annotatedTree, (node) => {
        if (node.kind !== "other") count += 1;
    });
    return count;
}

function renderRoot() {
    if (DEMO) {
        archiveRootName.textContent = "Demo folder";
        archiveRootHint.textContent =
            "This preview uses sample course data. Load the unpacked extension to archive a real course.";
        connectButton.textContent = "Choose Folder";
        return;
    }
    archiveRootName.textContent = rootHandle ? rootHandle.name : "No folder selected";
    if (!rootHandle) {
        archiveRootHint.textContent = "Choose one parent folder for your course archives.";
    } else if (rootPermission === "granted") {
        archiveRootHint.textContent =
            "Course files will be saved inside this folder. Existing local files are never deleted.";
    } else {
        archiveRootHint.textContent = "Folder remembered, permission required.";
    }
    connectButton.textContent = rootHandle ? "Change Folder" : "Choose Folder";
    if (grantButton) {
        grantButton.hidden = DEMO || !rootHandle || rootPermission === "granted";
    }
}

function renderWarnings() {
    const warnings = snapshot?.warnings || [];
    if (!warningPanel) return;
    if (!warnings.length) {
        warningPanel.hidden = true;
        return;
    }
    warningPanel.hidden = false;
    warningHeading.textContent = `Scan completed with ${warnings.length} warning${warnings.length === 1 ? "" : "s"}`;
    warningSummary.textContent = warnings.map((warning) => warning.message).join("\n");
}

function renderRemoved() {
    const removed = archiveDiff.removed || [];
    if (!removed.length) {
        removedPanel.hidden = true;
        return;
    }
    removedPanel.hidden = false;
    removedHeading.textContent = `${removed.length} item${removed.length === 1 ? "" : "s"} no longer in the course`;
    removedSummary.textContent =
        "These items stay on disk. This version never deletes local files.";
}

function renderTreeRows() {
    renderTree(
        treeContainer,
        {
            tree: annotatedTree,
            diff: archiveDiff,
            selectedKeys,
            collapsedIds,
        },
        {
            toggleNode: (node, checked) => {
                for (const key of collectSelectableKeys(node)) {
                    if (checked) selectedKeys.add(key);
                    else selectedKeys.delete(key);
                }
                renderTreeRows();
                renderSelectionSummary();
                refreshButtons();
            },
            toggleDisclosure: (node) => {
                if (collapsedIds.has(node.id)) collapsedIds.delete(node.id);
                else collapsedIds.add(node.id);
                renderTreeRows();
            },
            toggleAttachment: (node, attachment, checked) => {
                const key = attachmentKey(node.id, attachment.key);
                if (checked) {
                    selectedKeys.add(key);
                } else {
                    selectedKeys.delete(key);
                }
                renderTreeRows();
                renderSelectionSummary();
                refreshButtons();
            },
        },
    );
}

function currentPlan() {
    return buildArchivePlan({
        tree: annotatedTree,
        selectedKeys,
        state: courseState,
        courseId: snapshot.course.courseId,
    });
}

function selectAllAvailable() {
    selectedKeys.clear();
    for (const node of annotatedTree) {
        for (const key of collectSelectableKeys(node)) selectedKeys.add(key);
    }
    renderTreeRows();
    renderSelectionSummary();
    refreshButtons();
}

function clearSelection() {
    selectedKeys.clear();
    renderTreeRows();
    renderSelectionSummary();
    refreshButtons();
}

function renderSelectionSummary() {
    const plan = currentPlan();
    const summary = summarizePlan(plan);
    selectionSummary.textContent = plan.length
        ? `${summary.writeCount} files, ${summary.renameCount} moves`
        : "No content selected";
    selectionHint.textContent = plan.length
        ? "Selected files will be added or updated. Local files are never deleted."
        : "Select changed content or choose unchanged items to download again.";
}

async function archiveSelection() {
    const plan = currentPlan();
    if (!plan.length) return;
    if (DEMO) {
        showDemoResult(plan);
        return;
    }
    if (!rootHandle) return;
    try {
        setBusy(true);
        resultPanel.hidden = true;
        if (!(await ensurePermission(rootHandle))) {
            throw new Error("Folder access was not granted.");
        }
        rootPermission = "granted";
        renderRoot();
        const directoryName =
            courseState?.directoryName ||
            buildCourseDirectoryName(snapshot.course?.title || "", snapshot.course?.courseId || "");
        const report = await archiveCourse({
            archiveRootHandle: rootHandle,
            directoryName,
            snapshot,
            plan,
            onProgress: ({ completed, total, op }) =>
                setStatus(
                    op
                        ? `Archiving ${completed} of ${total}: ${describeOp(op)}`
                        : "Finishing archive report...",
                ),
        });

        const nextState = applyArchiveResults({
            state: courseState || createEmptyState(directoryName),
            tree: annotatedTree,
            plan,
            results: report.results,
        });
        nextState.directoryName = directoryName;
        await saveCourseState(rootId, courseId, nextState);
        courseState = nextState;

        try {
            const courseHandle = await rootHandle.getDirectoryHandle(directoryName, {
                create: true,
            });
            const controlHandle = await getOrCreateNestedDirectory(courseHandle, [".bb"]);
            await writeJson(controlHandle, "state.json", {
                schemaVersion: courseState.schemaVersion,
                directoryName,
                items: courseState.items,
            });
        } catch (error) {
            console.error("Could not write the local state manifest:", error);
        }

        rebuildDerivedState();
        renderWorkspace();
        showResult(report);
        setStatus(
            report.sessionExpired
                ? "Blackboard signed you out. Sign in again and retry failed files."
                : report.summary.failedOpCount
                  ? "Archive finished with errors. Successful items were saved."
                  : "Archive updated.",
            report.sessionExpired || report.summary.failedOpCount ? "error" : "info",
        );
    } catch (error) {
        console.error("Course archive failed:", error);
        setStatus(error?.message || "The course could not be archived.", "error");
        showTechnicalError(error);
    } finally {
        setBusy(false);
    }
}

function describeOp(op) {
    const path = (op.path || op.to || []).join("/") || "course item";
    if (op.type === "write-file") return path;
    if (op.type === "rename") return `Moving ${path}`;
    return path;
}

function showDemoResult(plan) {
    resultPanel.hidden = false;
    resultHeading.textContent = "Demo only";
    resultSummary.textContent = `This preview would run ${plan.length} filesystem operations. Load the unpacked extension on a real Blackboard outline to download files.`;
    technicalOutput.textContent = JSON.stringify(plan, null, 4);
    setStatus("Demo plan generated. Nothing was written to disk.");
}

function showResult(report) {
    const summary = report.summary;
    const failed = (report.results || []).filter((result) => result.status === "failed");
    resultPanel.hidden = false;
    resultHeading.textContent =
        report.status === "completed" ? "Archive completed" : "Archive completed with issues";
    const fallbackNote = summary.fallbackDownloadCount
        ? ` ${summary.fallbackDownloadCount} moved file${summary.fallbackDownloadCount === 1 ? "" : "s"} re-downloaded because an in-place move was unavailable or involved a rename conflict.`
        : "";
    resultSummary.textContent = `${summary.downloadedFileCount} files downloaded, ${summary.renamedCount} moved, ${summary.failedOpCount} failed.${fallbackNote} Local files were not deleted.`;
    if (failedSummary) {
        failedSummary.textContent = failed.length
            ? failed
                  .map(
                      (result) =>
                          `${(result.path || []).join("/") || result.contentId}: ${result.error?.message || "failed"}`,
                  )
                  .join("\n")
            : "";
    }
    technicalOutput.textContent = JSON.stringify(report, null, 4);
}

async function copyDetails() {
    const text = technicalOutput?.textContent || "";
    if (!text) return;
    try {
        await navigator.clipboard.writeText(text);
        setStatus("Copied archive details.");
    } catch {
        setStatus("Could not copy details.", "error");
    }
}

function showTechnicalError(error) {
    resultPanel.hidden = false;
    resultHeading.textContent = "Archive could not be completed";
    resultSummary.textContent =
        "Check that Blackboard is still signed in and the archive folder is available.";
    technicalOutput.textContent = JSON.stringify(
        { name: error?.name || "Error", message: error?.message || String(error) },
        null,
        2,
    );
}

async function connectRoot() {
    if (DEMO) {
        setStatus("Folder picking is only available in the installed extension.");
        return;
    }
    try {
        setBusy(true);
        const candidate = await showDirectoryPicker({
            id: "bb-course-archiver-root",
            mode: "readwrite",
            startIn: "documents",
        });
        if (!(await ensurePermission(candidate))) {
            setStatus("Folder access was not granted.", "error");
            return;
        }
        const saved = await loadArchiveRoot().catch(() => null);
        let nextRootId = null;
        if (saved?.rootId && (await handlesAreSame(saved.handle, candidate))) {
            nextRootId = saved.rootId;
        } else {
            nextRootId = crypto.randomUUID();
        }
        await saveArchiveRoot(candidate, nextRootId);
        rootHandle = candidate;
        rootId = nextRootId;
        rootPermission = "granted";
        courseState = await loadCourseState(rootId, courseId).catch(() => null);
        if (!courseState) await tryRestoreStateFromDisk();
        rebuildDerivedState();
        renderWorkspace();
        setStatus("Archive folder is ready.");
    } catch (error) {
        if (error?.name !== "AbortError") {
            console.error(error);
            setStatus("The archive folder could not be connected.", "error");
        }
    } finally {
        setBusy(false);
    }
}

async function grantRoot() {
    if (DEMO || !rootHandle) return;
    try {
        setBusy(true);
        if (!(await ensurePermission(rootHandle))) {
            setStatus("Folder access was not granted.", "error");
            rootPermission = await rootHandle
                .queryPermission({ mode: "readwrite" })
                .catch(() => "prompt");
            renderRoot();
            refreshButtons();
            return;
        }
        rootPermission = "granted";
        if (!courseState) await tryRestoreStateFromDisk();
        if (courseState) {
            rebuildDerivedState();
            renderWorkspace();
        } else {
            renderRoot();
            refreshButtons();
        }
        setStatus("Archive folder is ready.");
    } catch (error) {
        console.error(error);
        setStatus("Folder access was not granted.", "error");
    } finally {
        setBusy(false);
    }
}

async function forgetRoot() {
    if (DEMO) return;
    await forgetArchiveRoot();
    rootHandle = null;
    rootId = null;
    rootPermission = "unknown";
    courseState = null;
    rebuildDerivedState();
    renderWorkspace();
    setStatus("Saved archive folder was forgotten.");
}

async function restoreRoot() {
    if (DEMO) return;
    const saved = await loadArchiveRoot();
    if (!saved) return;
    rootHandle = saved.handle;
    rootId = saved.rootId;
    try {
        rootPermission = await rootHandle.queryPermission({ mode: "readwrite" });
    } catch {
        rootPermission = "prompt";
    }
    renderRoot();
}

/**
 * IndexedDB is empty after a reinstall or on another computer. The archive
 * folder is the durable copy: .bb/course.json identifies the course and
 * .bb/state.json carries the receipts. Only attempt this with read/write
 * permission already granted (never trigger a prompt from here).
 */
async function tryRestoreStateFromDisk() {
    if (DEMO || !rootHandle || !courseId || rootPermission !== "granted") return false;
    const restored = await restoreStateFromArchiveRoot(rootHandle, courseId).catch(
        () => null,
    );
    if (!restored) return false;
    courseState = restored;
    if (rootId) {
        try {
            await saveCourseState(rootId, courseId, restored);
        } catch (error) {
            console.error("Could not cache the restored course state:", error);
        }
    }
    return true;
}

async function ensurePermission(handle) {
    const options = { mode: "readwrite" };
    if ((await handle.queryPermission(options)) === "granted") return true;
    return (await handle.requestPermission(options)) === "granted";
}

async function handlesAreSame(left, right) {
    if (!left || !right) return false;
    if (left === right) return true;
    try {
        return await left.isSameEntry(right);
    } catch {
        return false;
    }
}

function setBusy(value) {
    isBusy = value;
    refreshButtons();
}

function refreshButtons() {
    connectButton.disabled = isBusy || DEMO;
    if (grantButton) {
        grantButton.disabled =
            isBusy || DEMO || !rootHandle || rootPermission === "granted";
    }
    forgetButton.disabled = isBusy || DEMO || !rootHandle;
    selectAllButton.disabled = isBusy || !snapshot;
    clearButton.disabled = isBusy || !snapshot;
    const planReady = snapshot && annotatedTree && currentPlan().length > 0;
    archiveButton.disabled =
        isBusy ||
        !snapshot ||
        (!DEMO && (!rootHandle || rootPermission !== "granted")) ||
        !planReady;
    archiveButton.textContent = isBusy ? "Archiving..." : "Archive Selected Content";
    treeContainer.classList.toggle("is-busy", isBusy);
}

function setStatus(message, tone = "info") {
    statusText.textContent = message;
    if (statusPanel) statusPanel.dataset.tone = tone;
}
