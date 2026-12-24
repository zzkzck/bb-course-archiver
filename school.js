export const BLACKBOARD_ORIGIN = "https://blackboard.cuhk.edu.hk";

export const OUTLINE_URL_PATTERN =
    /^https:\/\/blackboard\.cuhk\.edu\.hk\/ultra\/courses\/[^/]+\/outline(?:[/?#]|$)/i;

export const COURSE_ID_PATH_PATTERN = /\/ultra\/courses\/([^/]+)\/outline/;

export const SCAN_MESSAGE = "START_COURSE_SCAN";
export const BACKGROUND_SCAN_MESSAGE = "SCAN_ACTIVE_COURSE";
export const SNAPSHOT_STORAGE_PREFIX = "course-snapshot:";
export const DOC_CACHE_STORAGE_PREFIX = "course-doc-cache:";

export function isOutlineUrl(value) {
    return typeof value === "string" && OUTLINE_URL_PATTERN.test(value);
}

export function getCourseIdFromUrl(urlOrPath) {
    const path = toPathname(urlOrPath);
    const match = path.match(COURSE_ID_PATH_PATTERN);
    return match ? match[1] : "";
}

export function snapshotStorageKey(courseId) {
    return `${SNAPSHOT_STORAGE_PREFIX}${courseId}`;
}

export function docCacheStorageKey(courseId) {
    return `${DOC_CACHE_STORAGE_PREFIX}${courseId}`;
}

function toPathname(urlOrPath) {
    const value = String(urlOrPath || "");
    if (value.includes("://")) {
        try {
            return new URL(value).pathname;
        } catch {
            return value;
        }
    }
    return value;
}
