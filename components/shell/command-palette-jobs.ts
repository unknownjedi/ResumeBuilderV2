export interface PaletteJobResult {
  id: string;
  title: string;
  company: string;
  location?: string | null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

/**
 * Normalizes `/api/jobs` search results for the command palette.
 *
 * The jobs API returns `companyName` (not `company`), so the palette must accept
 * both spellings instead of filtering every result out.
 */
export function normalizePaletteJobResults(
  data: unknown,
  limit = 6
): PaletteJobResult[] {
  const root =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;
  const raw = Array.isArray(data)
    ? data
    : Array.isArray(root?.items)
      ? root.items
      : Array.isArray(root?.jobs)
        ? root.jobs
        : [];

  const results: PaletteJobResult[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const id = asString(rec.id);
    const title = asString(rec.title);
    const company = asString(rec.company) ?? asString(rec.companyName);
    if (!id || !title || !company) continue;
    results.push({
      id,
      title,
      company,
      location: asString(rec.locationText) ?? asString(rec.location) ?? null,
    });
    if (results.length >= limit) break;
  }
  return results;
}
