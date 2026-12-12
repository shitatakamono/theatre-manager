export type ProjectLineSettings = {
  insertion: string[] | null;
  attendance: Record<string, string[]>;
};

export type ProjectLineSettingsView = {
  settings: ProjectLineSettings;
  categories: { id: string; label: string }[];
  recipients: {
    id: string;
    label: string;
    people: { name: string; lineStatus: "linked" | "not_linked" | "unknown" }[];
  }[];
};

export const DEFAULT_INSERTION_RECIPIENTS = ["owner", "production"];
export const DEFAULT_ATTENDANCE_RECIPIENTS = ["owner", "production", "direction"];

export function defaultProjectLineSettings(): ProjectLineSettings {
  return { insertion: null, attendance: {} };
}

export function lineRecipientSelections(settings: ProjectLineSettings, category: string | null): string[] {
  if (category === null) return settings.insertion ?? DEFAULT_INSERTION_RECIPIENTS;
  return Object.hasOwn(settings.attendance, category) ? settings.attendance[category] : DEFAULT_ATTENDANCE_RECIPIENTS;
}
