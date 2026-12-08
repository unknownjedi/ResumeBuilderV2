export type NotificationKind =
  | "new_job_match"
  | "due_followup"
  | "stale_application"
  | "interview_scheduled"
  | "offer_deadline"
  | "source_failure"
  | "digest";

export interface NotificationHrefSource {
  kind: NotificationKind;
  resourceId: string | null;
}

/**
 * Maps a notification to the route that actually exists. Application-scoped
 * notifications open the pipeline with a query param because there is no
 * `/applications/<id>` route.
 */
export function notificationHref(item: NotificationHrefSource): string {
  switch (item.kind) {
    case "new_job_match":
      return item.resourceId
        ? `/jobs/${encodeURIComponent(item.resourceId)}`
        : "/discover";
    case "source_failure":
      return "/settings?tab=sources";
    case "digest":
      return "/";
    case "due_followup":
    case "stale_application":
    case "interview_scheduled":
    case "offer_deadline":
    default:
      return item.resourceId
        ? `/applications?applicationId=${encodeURIComponent(item.resourceId)}`
        : "/applications";
  }
}
