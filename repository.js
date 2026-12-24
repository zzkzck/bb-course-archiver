import { normalizeCourseState } from "./state.js";

const DATABASE_NAME = "bb-course-archiver";
const DATABASE_VERSION = 4;
const ROOT_STORE_NAME = "archive-root";
const COURSE_STORE_NAME = "course-states";
const ROOT_KEY = "current";

/**
 * Persistence layout:
 *   archive-root/current        -> { handle, rootId }
 *   course-states/<rootId>:<courseId> -> { schemaVersion, directoryName, items }
 *
 * Course state is keyed by rootId, so choosing a different archive folder
 * starts with a clean "not synced" view instead of reusing paths from the old
 * folder. The File System Access handle is still stored in IndexedDB because
 * it cannot be serialised into a JSON manifest.
 */
export async function loadArchiveRoot() {
    const record = await runStoreRequest(ROOT_STORE_NAME, "readonly", (store) =>
        store.get(ROOT_KEY),
    );
    return record && record.handle && record.rootId
        ? { handle: record.handle, rootId: record.rootId }
        : null;
}

export async function saveArchiveRoot(handle, rootId) {
    await runStoreRequest(ROOT_STORE_NAME, "readwrite", (store) =>
        store.put({ handle, rootId }, ROOT_KEY),
    );
}

export async function forgetArchiveRoot() {
    await runStoreRequest(ROOT_STORE_NAME, "readwrite", (store) =>
        store.delete(ROOT_KEY),
    );
}

export async function loadCourseState(rootId, courseId) {
    if (!rootId || !courseId) return null;
    const record = await runStoreRequest(COURSE_STORE_NAME, "readonly", (store) =>
        store.get(courseStateKey(rootId, courseId)),
    );
    return normalizeCourseState(record);
}

export async function saveCourseState(rootId, courseId, state) {
    if (!rootId) throw new Error("No archive root is selected.");
    const normalized = normalizeCourseState(state);
    if (!normalized) throw new Error("Invalid course state.");
    const record = {
        key: courseStateKey(rootId, courseId),
        rootId,
        courseId,
        schemaVersion: normalized.schemaVersion,
        directoryName: normalized.directoryName,
        items: normalized.items,
        updatedAt: new Date().toISOString(),
    };
    await runStoreRequest(COURSE_STORE_NAME, "readwrite", (store) => store.put(record));
    return normalized;
}

export function courseStateKey(rootId, courseId) {
    return `${rootId}:${courseId}`;
}

async function openDatabase() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
        request.onupgradeneeded = () => {
            const database = request.result;
            for (const oldStore of [
                "file-system-handles",
                "course-state",
                "course-commits",
                "course-repositories",
            ]) {
                if (database.objectStoreNames.contains(oldStore)) {
                    database.deleteObjectStore(oldStore);
                }
            }
            if (!database.objectStoreNames.contains(ROOT_STORE_NAME)) {
                database.createObjectStore(ROOT_STORE_NAME);
            }
            if (!database.objectStoreNames.contains(COURSE_STORE_NAME)) {
                database.createObjectStore(COURSE_STORE_NAME, { keyPath: "key" });
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () =>
            reject(request.error || new Error("Could not open archive history."));
    });
}

async function runStoreRequest(storeName, mode, createRequest) {
    const database = await openDatabase();
    try {
        return await new Promise((resolve, reject) => {
            const transaction = database.transaction(storeName, mode);
            const request = createRequest(transaction.objectStore(storeName));
            let result;
            request.onsuccess = () => {
                result = request.result;
            };
            request.onerror = () => reject(request.error);
            transaction.oncomplete = () => resolve(result);
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error);
        });
    } finally {
        database.close();
    }
}
