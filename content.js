// Classic content script (no static import allowed here). The modules are
// loaded dynamically from extension URLs; the guard stops double injection
// from registering two listeners.
if (!globalThis.__bbCourseArchiverListening) {
    globalThis.__bbCourseArchiverListening = true;
    const SCAN_MESSAGE = "START_COURSE_SCAN";

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (!message || message.type !== SCAN_MESSAGE) return;
        handleScan(message.docCache || {})
            .then((result) => sendResponse(result))
            .catch(async (error) => {
                let courseId = "";
                try {
                    const school = await import(chrome.runtime.getURL("school.js"));
                    courseId = school.getCourseIdFromUrl(window.location.href);
                } catch {
                    courseId = "";
                }
                sendResponse({
                    ok: false,
                    error: String(error?.message || error),
                    courseId,
                });
            });
        return true;
    });

    async function handleScan(docCache) {
        const { scanCourse } = await import(chrome.runtime.getURL("scanner.js"));
        const { snapshot, docCache: updatedCache } = await scanCourse({ docCache });
        return { ok: true, snapshot, docCache: updatedCache };
    }
}
