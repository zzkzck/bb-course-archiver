/**
 * Thin adapter for Blackboard's session-authenticated course-contents API.
 *
 * The endpoints are the ones the Ultra web UI itself calls (/learn/api/v1).
 * `fields` keeps responses small: outline items have no body; only a changed
 * document is fetched in full.
 */
export const CONTENT_FIELDS =
    "id,parentId,title,position,modifiedDate,contentHandler,contentDetail";
export const DOCUMENT_FIELDS = "body,modifiedDate";

export function buildChildrenUrl(courseId, contentId, origin) {
    const url = new URL(
        `/learn/api/v1/courses/${courseId}/contents/${contentId}/children`,
        origin,
    );
    // Keep `@view` literal: this is the exact query shape the Ultra web UI
    // uses and the shape verified against CUHK's Blackboard instance.
    url.search = `@view=Summary&limit=100&fields=${CONTENT_FIELDS}`;
    return url.toString();
}

export function buildContentUrl(courseId, contentId, origin) {
    const url = new URL(
        `/learn/api/v1/courses/${courseId}/contents/${contentId}`,
        origin,
    );
    url.search = `@view=Summary&fields=${DOCUMENT_FIELDS}`;
    return url.toString();
}

export async function fetchChildren(courseId, contentId, origin, { fetchImpl = fetch } = {}) {
    const items = [];
    const visited = new Set();
    let url = buildChildrenUrl(courseId, contentId, origin);
    let pageCount = 0;

    while (url) {
        if (visited.has(url)) throw new Error("The course contents API returned a paging loop.");
        visited.add(url);
        pageCount += 1;
        if (pageCount > 500) throw new Error("The course contents API returned too many pages.");

        const response = await fetchImpl(url, {
            credentials: "include",
            cache: "no-store",
        });
        if (!response.ok) {
            throw new Error(`Course contents request failed with HTTP ${response.status}.`);
        }
        const data = await response.json();
        const pageItems = Array.isArray(data)
            ? data
            : Array.isArray(data?.results)
              ? data.results
              : null;
        if (!pageItems) {
            throw new Error("The course contents response has no results collection.");
        }
        items.push(...pageItems);
        const nextPage = !Array.isArray(data) ? data?.paging?.nextPage : "";
        url = nextPage ? new URL(nextPage, origin).toString() : null;
    }

    return items;
}

export async function fetchDocumentBody(
    courseId,
    contentId,
    origin,
    { fetchImpl = fetch } = {},
) {
    const response = await fetchImpl(buildContentUrl(courseId, contentId, origin), {
        credentials: "include",
        cache: "no-store",
    });
    if (!response.ok) {
        throw new Error(`Document request failed with HTTP ${response.status}.`);
    }
    const data = await response.json();
    return data?.body || null;
}
