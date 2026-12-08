import * as cheerio from "cheerio";
import type { AnyNode } from "domhandler";
import {
  canonicalizeJobUrl,
  ConnectorError,
  type FetchBatch,
  type JobSourceConnector,
  type NormalizedJob,
  type SourceConfig,
  type ValidationResult,
  type WorkplaceType,
} from "../types";
import {
  fetchPublicWithConditional,
  inferCountryCode,
  isRecord,
  mapSsrfErrorToConnectorError,
  nonEmptyString,
  normalizeDescription,
  normalizeWorkplaceType,
  parseFeedDateToIso,
  stableHashId,
  throwIfHttpErrorStatus,
  validateStaticOrConfiguredUrl,
} from "../utils";

export interface ParsedRssFeedItem {
  feedTitle: string | null;
  feedLink: string | null;
  title: string | null;
  link: string | null;
  guid: string | null;
  descriptionHtml: string | null;
  descriptionText: string | null;
  pubDate: string | null;
  updated: string | null;
  locationText: string | null;
  companyName: string | null;
  categories: string[];
  author: string | null;
  raw: Record<string, unknown> | null;
}

export interface ParsedRssFeed {
  format: "rss" | "atom";
  feedTitle: string | null;
  feedLink: string | null;
  items: ParsedRssFeedItem[];
}

function localTagName(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const rec = node as { name?: unknown; tagName?: unknown };
  const raw =
    typeof rec.name === "string"
      ? rec.name
      : typeof rec.tagName === "string"
        ? rec.tagName
        : "";
  const withoutPrefix = raw.includes(":") ? raw.split(":").pop() ?? raw : raw;
  return withoutPrefix.trim().toLowerCase();
}

function childText(
  $: cheerio.CheerioAPI,
  element: AnyNode,
  names: readonly string[]
): string | null {
  const wanted = new Set(names.map((n) => n.toLowerCase()));
  let result: string | null = null;
  $(element)
    .children()
    .each((_index, child) => {
      if (result !== null) return;
      if (!wanted.has(localTagName(child))) return;
      const text = $(child).text().trim();
      if (text) result = text;
    });
  return result;
}

function collectCategories(
  $: cheerio.CheerioAPI,
  element: AnyNode
): string[] {
  const categories: string[] = [];
  $(element)
    .children()
    .each((_index, child) => {
      if (localTagName(child) !== "category") return;
      const term = $(child).attr("term")?.trim() ?? $(child).text().trim();
      if (term) categories.push(term);
    });
  return categories;
}

function firstAtomLink(
  $: cheerio.CheerioAPI,
  element: AnyNode
): string | null {
  let fallback: string | null = null;
  let alternate: string | null = null;
  $(element)
    .children()
    .each((_index, child) => {
      if (localTagName(child) !== "link") return;
      const href = $(child).attr("href")?.trim();
      if (!href) return;
      const rel = ($(child).attr("rel") ?? "alternate").toLowerCase();
      if (rel === "alternate" && !alternate) {
        alternate = href;
      } else if (!fallback) {
        fallback = href;
      }
    });
  return alternate ?? fallback;
}

function parseItem(
  $: cheerio.CheerioAPI,
  element: AnyNode,
  format: "rss" | "atom",
  feedTitle: string | null,
  feedLink: string | null
): ParsedRssFeedItem {
  const title = childText($, element, ["title"]);
  const link =
    (format === "atom" ? firstAtomLink($, element) : null) ??
    childText($, element, ["link"]);
  const guid = childText($, element, ["guid", "id"]);
  const contentHtml = childText($, element, ["encoded", "content"]);
  const summaryText = childText($, element, ["description", "summary"]);
  const pubDate = childText($, element, [
    "pubdate",
    "published",
    "issued",
    "date",
    "dc:date",
  ]);
  const updated = childText($, element, ["updated", "modified"]);
  const locationText = childText($, element, [
    "location",
    "joblocation",
    "geolocation",
    "region",
  ]);
  const companyName = childText($, element, [
    "company",
    "companyname",
    "author",
    "creator",
  ]);
  const categories = collectCategories($, element);
  const author = childText($, element, ["author", "creator"]);

  return {
    feedTitle,
    feedLink,
    title,
    link,
    guid,
    descriptionHtml: contentHtml ?? (summaryText && /<[^>]+>/.test(summaryText) ? summaryText : null),
    descriptionText: summaryText,
    pubDate,
    updated,
    locationText,
    companyName,
    categories,
    author,
    raw: null,
  };
}

/**
 * Parses an RSS 2.0 or Atom document into feed items. Throws
 * `ConnectorError("UNSUPPORTED_STRUCTURE")` when the document is not a feed or
 * contains no items, so validation can reject arbitrary HTML/JSON clearly.
 */
export function parseRssFeed(xml: string): ParsedRssFeed {
  const trimmed = xml.trim();
  if (!trimmed) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      "The feed response was empty.",
      { retryable: false }
    );
  }

  let $: cheerio.CheerioAPI;
  try {
    $ = cheerio.load(trimmed, { xmlMode: true });
  } catch (err) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      "The feed document could not be parsed as XML.",
      { retryable: false, cause: err }
    );
  }

  const feedRoot = $("feed").first();
  const isAtom = feedRoot.length > 0;
  const feedTitle = isAtom
    ? feedRoot.children("title").first().text().trim() || null
    : $("rss > channel > title").first().text().trim() || null;
  const feedLink = isAtom
    ? firstAtomLink($, feedRoot[0])
    : $("rss > channel > link").first().text().trim() || null;

  const itemElements = isAtom
    ? feedRoot.children("entry").toArray()
    : $("rss > channel > item").toArray();

  if (itemElements.length === 0) {
    throw new ConnectorError(
      "UNSUPPORTED_STRUCTURE",
      "The URL did not return an RSS 2.0 feed or Atom feed with any items. Use the Generic Career Page connector for HTML pages, or the JSON feed connector for JSON APIs.",
      { retryable: false }
    );
  }

  return {
    format: isAtom ? "atom" : "rss",
    feedTitle,
    feedLink,
    items: itemElements.map((element) =>
      parseItem($, element, isAtom ? "atom" : "rss", feedTitle, feedLink)
    ),
  };
}

function splitCompanyValue(value: string | null): string | null {
  const cleaned = nonEmptyString(value);
  if (!cleaned) return null;
  // Atom author fields are often "Acme Corp (careers@acme.com)".
  const withoutEmail = cleaned.replace(/\([^)]*\)/g, "").trim();
  return withoutEmail.length > 0 ? withoutEmail : cleaned;
}

export function normalizeRssFeedItem(
  item: ParsedRssFeedItem,
  config: SourceConfig
): NormalizedJob {
  const title = nonEmptyString(item.title);
  if (!title) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      "An RSS/Atom item is missing a title.",
      { retryable: false }
    );
  }

  const link = nonEmptyString(item.link);
  const guid = nonEmptyString(item.guid);
  const canonicalUrl = canonicalizeJobUrl(link ?? guid ?? "");
  const externalId =
    guid ?? link ?? stableHashId("rss", title, item.feedTitle, item.pubDate);

  const rawHtml = nonEmptyString(item.descriptionHtml);
  const rawText = nonEmptyString(item.descriptionText);
  const { descriptionText, descriptionHtmlSanitized } = normalizeDescription(
    rawHtml,
    rawText
  );

  const locationText =
    nonEmptyString(item.locationText) ??
    nonEmptyString(item.categories.find((c) => /remote|india|hybrid|onsite/i.test(c)));

  const companyName =
    nonEmptyString(config.companyName) ??
    nonEmptyString(config.displayName) ??
    splitCompanyValue(item.companyName) ??
    nonEmptyString(item.feedTitle) ??
    "Unknown Company";

  const workplaceType: WorkplaceType = normalizeWorkplaceType(
    locationText,
    locationText
  );

  const employerPostedAt =
    parseFeedDateToIso(item.pubDate) ?? parseFeedDateToIso(item.updated);

  return {
    externalId: externalId.startsWith("rss:") ? externalId : `rss:${externalId}`,
    title,
    companyName,
    descriptionText,
    descriptionHtmlSanitized,
    locationText,
    countryCode: inferCountryCode(locationText),
    workplaceType,
    employmentType: null,
    seniorityMin: null,
    seniorityMax: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    salaryPeriod: null,
    salarySourceType: null,
    employerPostedAt,
    sourceUpdatedAt: parseFeedDateToIso(item.updated),
    canonicalUrl,
    applyUrl: canonicalUrl,
    rawMetadata: {
      sourceType: "rss_feed",
      feedTitle: item.feedTitle,
      feedLink: item.feedLink,
      guid: item.guid,
      categories: item.categories,
      author: item.author,
    },
  };
}

function itemFromRaw(raw: unknown, config: SourceConfig): ParsedRssFeedItem {
  if (!isRecord(raw)) {
    throw new ConnectorError(
      "MALFORMED_RESPONSE",
      "An RSS/Atom feed item must be an object.",
      { retryable: false }
    );
  }

  // Items produced by fetch() already carry parsed fields.
  if (typeof raw.title === "string" || typeof raw.link === "string") {
    return {
      feedTitle: nonEmptyString(raw.feedTitle),
      feedLink: nonEmptyString(raw.feedLink),
      title: nonEmptyString(raw.title),
      link: nonEmptyString(raw.link),
      guid: nonEmptyString(raw.guid),
      descriptionHtml: nonEmptyString(raw.descriptionHtml),
      descriptionText: nonEmptyString(raw.descriptionText),
      pubDate: nonEmptyString(raw.pubDate),
      updated: nonEmptyString(raw.updated),
      locationText: nonEmptyString(raw.locationText),
      companyName: nonEmptyString(raw.companyName),
      categories: Array.isArray(raw.categories)
        ? raw.categories.filter((c): c is string => typeof c === "string")
        : [],
      author: nonEmptyString(raw.author),
      raw: null,
    };
  }

  throw new ConnectorError(
    "MALFORMED_RESPONSE",
    `RSS/Atom feed items must be parsed before normalization (${config.sourceType}).`,
    { retryable: false }
  );
}

export const rssFeedConnector: JobSourceConnector = {
  async validate(config: SourceConfig): Promise<ValidationResult> {
    const rawUrl = nonEmptyString(config.baseUrl);
    if (!rawUrl) {
      return {
        valid: false,
        errorCode: "INVALID_CONFIG",
        errorMessage: "An RSS/Atom feed URL is required.",
      };
    }

    try {
      await validateStaticOrConfiguredUrl(rawUrl, config);
      const response = await fetchPublicWithConditional(rawUrl, config, {
        accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.8",
        useConditionalHeaders: false,
      });
      throwIfHttpErrorStatus(response.status, "RSS/Atom feed");
      const parsed = parseRssFeed(response.text());
      return {
        valid: true,
        normalizedBaseUrl: canonicalizeJobUrl(rawUrl) ?? rawUrl,
        warnings:
          parsed.items.length === 0
            ? ["The feed is valid but currently has no items."]
            : undefined,
      };
    } catch (err) {
      if (err instanceof ConnectorError) {
        return {
          valid: false,
          errorCode: err.code,
          errorMessage: err.message,
        };
      }
      const mapped = mapSsrfErrorToConnectorError(err);
      return {
        valid: false,
        errorCode: mapped.code,
        errorMessage: mapped.message,
      };
    }
  },

  async fetch(config: SourceConfig): Promise<FetchBatch> {
    const rawUrl = nonEmptyString(config.baseUrl);
    if (!rawUrl) {
      throw new ConnectorError(
        "INVALID_CONFIG",
        "An RSS/Atom feed URL is required.",
        { retryable: false }
      );
    }

    const fetchedAt = new Date().toISOString();
    const response = await fetchPublicWithConditional(rawUrl, config, {
      accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.8",
    });

    if (response.status === 304) {
      return {
        jobs: [],
        isCompleteSnapshot: false,
        notModified: true,
        fetchedAt,
        sourceEtag: response.headers.get("etag") ?? config.lastEtag ?? undefined,
        sourceLastModified:
          response.headers.get("last-modified") ?? config.lastModified ?? undefined,
      };
    }

    throwIfHttpErrorStatus(response.status, "RSS/Atom feed");
    const parsed = parseRssFeed(response.text());

    return {
      jobs: parsed.items,
      // RSS/Atom feeds are rolling windows (latest N), not complete
      // inventories. Marking them complete would make the closure rule retire
      // jobs that merely rolled out of the window.
      isCompleteSnapshot: false,
      fetchedAt,
      sourceEtag: response.headers.get("etag") ?? undefined,
      sourceLastModified: response.headers.get("last-modified") ?? undefined,
    };
  },

  normalize(raw: unknown, config: SourceConfig): NormalizedJob[] {
    const items = Array.isArray(raw) ? raw : [raw];
    return items.map((item) => normalizeRssFeedItem(itemFromRaw(item, config), config));
  },
};
