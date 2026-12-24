import {
    BACKGROUND_SCAN_MESSAGE,
    SCAN_MESSAGE,
    docCacheStorageKey,
    getCourseIdFromUrl,
    isOutlineUrl,
    snapshotStorageKey,
} from "./school.js";

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== BACKGROUND_SCAN_MESSAGE) return;
    handleScan(message)
        .then((result) => sendResponse(result))
        .catch((error) =>
            sendResponse({
                ok: false,
                error: error?.message || String(error),
            }),
        );
    return true;
});

async function handleScan({ tabId, url }) {
    await setBadge("…");
    try {
        if (!isOutlineUrl(url)) {
            throw new Error("Open a Blackboard course outline before scanning.");
        }
        const courseId = getCourseIdFromUrl(url);
        if (!courseId) throw new Error("The scanned course could not be identified.");

        const cacheKey = docCacheStorageKey(courseId);
        let docCache = {};
        try {
            const cached = await chrome.storage.local.get(cacheKey);
            docCache = cached?.[cacheKey] || {};
        } catch {
            docCache = {};
        }

        const response = await requestCourseScan(tabId, courseId, docCache);
        if (!response?.ok || !response.snapshot) {
            throw new Error(response?.error || "The course scan failed.");
        }
        if (response.snapshot.course?.courseId !== courseId) {
            throw new Error("The scanned course did not match the open Blackboard tab.");
        }

        await chrome.storage.session.set({
            [snapshotStorageKey(courseId)]: response.snapshot,
        });
        if (response.docCache) {
            try {
                await chrome.storage.local.set({ [cacheKey]: response.docCache });
            } catch {
                // The scan still succeeded; the next scan simply refetches more.
            }
        }

        const archiverUrl = new URL(chrome.runtime.getURL("archiver.html"));
        archiverUrl.searchParams.set("courseId", courseId);
        await chrome.tabs.create({ url: archiverUrl.toString() });
        await setBadge("");
        return { ok: true, courseId };
    } catch (error) {
        await setBadge("!");
        throw error;
    }
}

async function requestCourseScan(tabId, courseId, docCache) {
    try {
        return await chrome.tabs.sendMessage(tabId, { type: SCAN_MESSAGE, docCache });
    } catch {
        try {
            await chrome.scripting.executeScript({
                target: { tabId },
                files: ["content.js"],
            });
            return await chrome.tabs.sendMessage(tabId, { type: SCAN_MESSAGE, docCache });
        } catch {
            throw new Error(
                "Could not contact Blackboard. Reload the course page and try again.",
            );
        }
    }
}

async function setBadge(text) {
    try {
        await chrome.action.setBadgeText({ text });
        await chrome.action.setBadgeBackgroundColor({
            color: text === "!" ? "#c5221f" : "#1a73e8",
        });
    } catch {
        // Badge APIs are best-effort.
    }
}
