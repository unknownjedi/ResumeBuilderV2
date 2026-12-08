import { SettingsWorkbench } from "@/features/settings/settings-workbench";

interface SettingsPageProps {
  searchParams: Promise<{
    tab?: string;
  }>;
}

export default async function SettingsPage({ searchParams }: SettingsPageProps) {
  const params = await searchParams;
  const initialTab =
    typeof params.tab === "string" && params.tab.trim()
      ? params.tab.trim()
      : null;

  return (
    <SettingsWorkbench
      key={initialTab ?? "ai"}
      initialTab={initialTab}
    />
  );
}
