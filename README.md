# BB Course Archiver

A Chrome extension for CUHK's Blackboard Ultra that downloads course materials and keeps a local archive up to date. It scans a course outline, lets you choose what to archive, and saves files to a folder on your computer. Later scans only download new or changed files and never delete files already on disk.

## Install

1. Open `chrome://extensions` in Chrome or Edge.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select this folder.

## Usage

1. Sign in to CUHK Blackboard and open a course's **Content / Outline** page.
2. Click the extension icon, then click **Scan Course**.
3. The workspace opens in a new tab. Choose or confirm an archive folder.
4. Review the automatically selected New / Modified / Moved items and click **Archive Selected Content**.
5. Scan the same course again later to update only what has changed.

The extension uses only your existing Blackboard session and does not bypass authentication. It archives downloadable files and document attachments only; external links, assignments, and tests are skipped.

## Notes

- Unofficial student project. Not affiliated with CUHK or Blackboard.
- Requires a Chromium-based browser with the File System Access API (current desktop Chrome or Edge).

## AI assistance

This project was developed with the help of AI coding assistants. The maintainer reviewed and tested all contributions.

## License

MIT — see [LICENSE](LICENSE).
