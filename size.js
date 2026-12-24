export function parseFileSize(value) {
    if (value === null || value === undefined || value === "") return null;
    const size = Number(value);
    return Number.isFinite(size) && size >= 0 ? size : null;
}
