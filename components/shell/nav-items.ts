import type { LucideIcon } from "lucide-react";
import {
  LayoutList,
  Search,
  UserCheck,
  SlidersHorizontal,
  FolderKanban,
  ScrollText,
  Settings,
} from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  shortDescription: string;
  icon: LucideIcon;
}

/**
 * Exact seven top-level destinations defined in Spec Section 4.1.
 * Do not add extra top-level navigation items.
 */
export const PRIMARY_NAV_ITEMS: NavItem[] = [
  {
    href: "/",
    label: "Overview",
    shortDescription: "Recommended jobs and pending actions",
    icon: LayoutList,
  },
  {
    href: "/discover",
    label: "Discover jobs",
    shortDescription: "Search, filter, source, and inspect jobs",
    icon: Search,
  },
  {
    href: "/profile",
    label: "Career profile",
    shortDescription: "Verified history, projects, skills, and evidence",
    icon: UserCheck,
  },
  {
    href: "/search-profiles",
    label: "Search profiles",
    shortDescription: "Role-specific preferences and ranking rules",
    icon: SlidersHorizontal,
  },
  {
    href: "/applications",
    label: "Applications & letters",
    shortDescription: "Track applications and draft tailored cover letters",
    icon: FolderKanban,
  },
  {
    href: "/resumes",
    label: "Resume drafts",
    shortDescription: "Tailored drafts, ATS checks, and immutable exports",
    icon: ScrollText,
  },
  {
    href: "/settings",
    label: "Settings",
    shortDescription: "AI CLI, sources, defaults, backup, and diagnostics",
    icon: Settings,
  },
];

const DISCOVER_NAV_ITEM = PRIMARY_NAV_ITEMS[1];

/**
 * Job detail pages live under `/jobs/<id>` but belong to the Discover section
 * of the app (they are opened from the Discover ledger/drawer).
 */
export function isJobDetailPath(pathname: string): boolean {
  return pathname === "/jobs" || pathname.startsWith("/jobs/");
}

/**
 * Resolves which top-level nav item owns a pathname. Job detail routes are
 * mapped to the Discover section instead of falling back to Overview so the
 * rail highlight and the top-bar title stay truthful.
 */
export function resolveNavItem(pathname: string): NavItem {
  if (pathname === "/") {
    return PRIMARY_NAV_ITEMS[0];
  }
  if (isJobDetailPath(pathname)) {
    return {
      ...DISCOVER_NAV_ITEM,
      label: "Job details",
      shortDescription: "Inspect a job posting, requirements, and evidence",
    };
  }
  const match = PRIMARY_NAV_ITEMS.find(
    (item) => item.href !== "/" && pathname.startsWith(item.href)
  );
  return match ?? PRIMARY_NAV_ITEMS[0];
}

/** Whether a top-level nav link should render as the active destination. */
export function isNavItemActive(item: NavItem, pathname: string): boolean {
  if (item.href === "/") {
    return pathname === "/";
  }
  if (item.href === DISCOVER_NAV_ITEM.href) {
    return (
      pathname === item.href ||
      pathname.startsWith(`${item.href}/`) ||
      isJobDetailPath(pathname)
    );
  }
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}
