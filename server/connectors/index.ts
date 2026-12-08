import { adzunaConnector } from "./adzuna";
import { ashbyConnector, parseAshbyBoardName } from "./ashby";
import {
  extractStructuredJobsFromDocument,
  genericCareersConnector,
} from "./generic-careers";
import {
  greenhouseConnector,
  parseGreenhouseBoardToken,
} from "./greenhouse";
import {
  jsonFeedConnector,
  normalizeJsonFeedItem,
  parseJsonFeedDocument,
} from "./json-feed";
import { leverConnector, parseLeverSiteIdentifier } from "./lever";
import {
  normalizeRssFeedItem,
  parseRssFeed,
  rssFeedConnector,
} from "./rss-feed";
import { bambooHrConnector } from "./bamboohr";
import { breezyConnector } from "./breezy";
import { phenomConnector } from "./phenom";
import { scrapeRecipeConnector } from "./scrape-recipe";
import { smartRecruitersConnector } from "./smartrecruiters";
import { workableConnector } from "./workable";
import { workdayConnector } from "./workday";
import {
  isRestrictedAutomatedSourceUrl,
  manualImportConnector,
  parseManualJobImport,
  type ManualJobImportInput,
} from "./manual-import";
import {
  canonicalizeJobUrl,
  ConnectorError,
  sanitizeJobHtml,
  type ConnectorErrorCode,
  type ConnectorSourceType,
  type FetchBatch,
  type JobSourceConnector,
  type NormalizedJob,
  type SalaryPeriod,
  type SalarySourceType,
  type SourceConfig,
  type ValidationResult,
  type WorkplaceType,
} from "./types";

const CONNECTORS: Record<ConnectorSourceType, JobSourceConnector> = {
  greenhouse: greenhouseConnector,
  lever: leverConnector,
  ashby: ashbyConnector,
  smartrecruiters: smartRecruitersConnector,
  workday: workdayConnector,
  workable: workableConnector,
  bamboohr: bambooHrConnector,
  breezy: breezyConnector,
  phenom: phenomConnector,
  scrape_recipe: scrapeRecipeConnector,
  generic_career_page: genericCareersConnector,
  rss_feed: rssFeedConnector,
  json_feed: jsonFeedConnector,
  adzuna: adzunaConnector,
  manual: manualImportConnector,
};

/**
 * Returns the connector implementation for a supported `sourceType`.
 * Throws `ConnectorError("INVALID_CONFIG")` for unknown or unsupported source types.
 */
export function getConnectorForSourceType(sourceType: string): JobSourceConnector {
  const normalized = sourceType.trim().toLowerCase() as ConnectorSourceType;
  if (Object.prototype.hasOwnProperty.call(CONNECTORS, normalized)) {
    return CONNECTORS[normalized];
  }
  throw new ConnectorError(
    "INVALID_CONFIG",
    `Unsupported job source type: "${sourceType}".`,
    { retryable: false }
  );
}

/**
 * Validates a job source configuration against its connector's rules.
 */
export async function validateSourceConfig(
  config: SourceConfig
): Promise<ValidationResult> {
  try {
    const connector = getConnectorForSourceType(config.sourceType);
    return await connector.validate(config);
  } catch (err) {
    if (err instanceof ConnectorError) {
      return {
        valid: false,
        errorCode: err.code,
        errorMessage: err.message,
      };
    }
    throw err;
  }
}

export {
  adzunaConnector,
  ashbyConnector,
  bambooHrConnector,
  breezyConnector,
  canonicalizeJobUrl,
  ConnectorError,
  extractStructuredJobsFromDocument,
  genericCareersConnector,
  greenhouseConnector,
  isRestrictedAutomatedSourceUrl,
  jsonFeedConnector,
  leverConnector,
  manualImportConnector,
  normalizeJsonFeedItem,
  normalizeRssFeedItem,
  phenomConnector,
  parseAshbyBoardName,
  parseGreenhouseBoardToken,
  parseJsonFeedDocument,
  parseLeverSiteIdentifier,
  parseManualJobImport,
  parseRssFeed,
  rssFeedConnector,
  sanitizeJobHtml,
  scrapeRecipeConnector,
  smartRecruitersConnector,
  workableConnector,
  workdayConnector,
};
export {
  buildAdzunaSearchUrl,
  fetchAdzunaSearch,
  normalizeAdzunaCountry,
  parseAdzunaResults,
} from "./adzuna";
export type {
  AdzunaCountry,
  AdzunaCredentials,
  AdzunaJobCandidate,
} from "./adzuna";

export type {
  ConnectorErrorCode,
  ConnectorSourceType,
  FetchBatch,
  JobSourceConnector,
  ManualJobImportInput,
  NormalizedJob,
  SalaryPeriod,
  SalarySourceType,
  SourceConfig,
  ValidationResult,
  WorkplaceType,
};
