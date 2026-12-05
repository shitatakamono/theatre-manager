export type DriveAudience = "members" | "editors";

export type DriveFolderRecord = {
  id: string;
  name: string;
  audience: DriveAudience;
  revision: string;
};

export type DriveAssetItem = {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string | null;
  webViewLink: string | null;
  folder: boolean;
};

export type DriveItemPage = {
  items: DriveAssetItem[];
  nextCursor: string | null;
};

export function isDriveId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{10,150}$/.test(value);
}

export function driveFolderUrl(id: string) {
  return `https://drive.google.com/drive/folders/${id}`;
}

export function extractDriveFolderId(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value.trim());
    const match = url.pathname.match(/^\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]+)\/?$/);
    const id = match?.[1];
    return url.origin === "https://drive.google.com" && !url.username && !url.password && isDriveId(id) ? id : null;
  } catch {
    return null;
  }
}
