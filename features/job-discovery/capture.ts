/**
 * Pure helpers for the Discover quick-capture flow. The bookmarklet opens the
 * local Discover page with the current URL and title prefilled; the user still
 * pastes the job description so restricted sites are never scraped.
 */

export function buildDiscoverCapturePath(
  captureUrl: string,
  title?: string | null
): string {
  const params = new URLSearchParams();
  params.set("capture", captureUrl.trim());
  const cleanTitle = title?.trim();
  if (cleanTitle) params.set("title", cleanTitle);
  return `/discover?${params.toString()}`;
}

export function buildDiscoverCaptureUrl(
  origin: string,
  captureUrl: string,
  title?: string | null
): string {
  const base = origin.replace(/\/+$/, "");
  return `${base}${buildDiscoverCapturePath(captureUrl, title)}`;
}

/**
 * Returns a `javascript:` bookmarklet href. Dragging it to the bookmarks bar
 * lets you capture any job page in one click.
 */
export function buildCaptureBookmarklet(origin: string): string {
  const base = `${origin.replace(/\/+$/, "")}/discover`;
  return (
    "javascript:(function(){" +
    `var base=${JSON.stringify(base)};` +
    "var url=location.href;" +
    "var title=document.title||'';" +
    "window.open(base+'?capture='+encodeURIComponent(url)+'&title='+encodeURIComponent(title),'_blank','noopener');" +
    "})();"
  );
}
