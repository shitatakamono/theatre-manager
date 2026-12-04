export type OrganizationRole = "admin" | "member";

export type CreatableOrganization = { id: string; name: string };

export function isOrganizationId(value: unknown): value is string {
  return typeof value === "string" && value.trim() === value && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
}

export function isDocumentId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 500
    && value.trim() === value && value !== "." && value !== ".."
    && !value.includes("/") && !/^__.*__$/.test(value);
}
