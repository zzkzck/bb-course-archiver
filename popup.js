import { BACKGROUND_SCAN_MESSAGE, isOutlineUrl } from "./school.js";

const scanButton = document.getElementById("scanButton");
const statusBadge = document.getElementById("statusBadge");
const statusText = document.getElementById("statusText");

scanButton.addEventListener("click", () => {
    void startScan();
});

async function startScan() {
    try {
        setBusy(true);
        setStatus("Starting scan...", "Scanning");
        const tab = await getActiveTab();
        if (!tab?.id) throw new Error("No active browser tab was found.");
        if (!isOutlineUrl(tab.url)) {
            throw new Error("Open a Blackboard course outline before scanning.");
        }

        const result = await chrome.runtime.sendMessage({
            type: BACKGROUND_SCAN_MESSAGE,
            tabId: tab.id,
            url: tab.url,
        });

        if (!result?.ok) {
            throw new Error(result?.error || "The course scan failed.");
        }

        setStatus("Scan completed. A workspace tab is open.", "Done");
        setBusy(false);
    } catch (error) {
        console.error("BB Course Archiver scan failed:", error);
        setStatus(error.message || "Could not scan this course.", "Error");
        setBusy(false);
    }
}

async function getActiveTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab;
}

function setBusy(isBusy) {
    scanButton.disabled = isBusy;
    scanButton.textContent = isBusy ? "Scanning..." : "Scan Course";
}

function setStatus(message, badge) {
    statusText.textContent = message;
    statusBadge.textContent = badge;
}
