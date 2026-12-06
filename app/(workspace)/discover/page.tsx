import { DiscoverWorkbench } from "@/features/job-discovery/discover-workbench";

interface DiscoverPageProps {
  searchParams: Promise<{
    job?: string;
    import?: string;
    action?: string;
    capture?: string;
    title?: string;
  }>;
}

export default async function DiscoverPage({ searchParams }: DiscoverPageProps) {
  const params = await searchParams;
  const initialJobId =
    typeof params.job === "string" && params.job.trim() ? params.job.trim() : null;
  const initialCaptureUrl =
    typeof params.capture === "string" && params.capture.trim()
      ? params.capture.trim()
      : null;
  const initialCaptureTitle =
    typeof params.title === "string" && params.title.trim()
      ? params.title.trim()
      : null;
  const initialOpenImport =
    Boolean(initialCaptureUrl) ||
    params.import === "1" ||
    params.import === "true" ||
    params.action === "add-url";

  return (
    <DiscoverWorkbench
      initialJobId={initialJobId}
      initialOpenImport={initialOpenImport}
      initialCaptureUrl={initialCaptureUrl}
      initialCaptureTitle={initialCaptureTitle}
    />
  );
}
