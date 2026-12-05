import { isDriveId, type DriveAssetItem } from "../drive-shared-assets.ts";

const folderMimeType = "application/vnd.google-apps.folder";
const shortcutMimeType = "application/vnd.google-apps.shortcut";
const metadataScope = "https://www.googleapis.com/auth/drive.metadata.readonly";
const endpoint = "https://www.googleapis.com/drive/v3/files";
export const MAX_DRIVE_DEPTH = 8;
export const DRIVE_PAGE_SIZE = 50;

export class DriveMetadataError extends Error {
  readonly code: "not_accessible" | "outside_root" | "unavailable";
  constructor(code: DriveMetadataError["code"]) {
    super(code);
    this.code = code;
  }
}

type Entry = {
  id: string;
  mimeType?: string;
  name?: string;
  modifiedTime?: string;
  webViewLink?: string;
  parents?: string[];
  trashed?: boolean;
};

export type DriveMetadata = {
  verifyFolder: (root: string) => Promise<void>;
  list: (root: string, path: readonly string[], token?: string) =>
    Promise<{ items: DriveAssetItem[]; nextToken: string | null }>;
};

function safeViewLink(value: unknown) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return ["https://drive.google.com", "https://docs.google.com"].includes(url.origin) &&
      !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function createDriveMetadata({
  provider, serviceAccount, oidcToken, fetchRequest = fetch, blockedRoots = new Set<string>(),
}: {
  provider?: string;
  serviceAccount?: string;
  oidcToken?: string | null;
  fetchRequest?: typeof fetch;
  blockedRoots?: ReadonlySet<string>;
}): DriveMetadata {
  const signal = AbortSignal.timeout(12_000);
  let access: Promise<string> | undefined;
  function request(url: URL | string, bearer?: string, body?: object) {
    return fetchRequest(url, {
      method: body ? "POST" : "GET",
      headers: {
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: "no-store", redirect: "error", signal,
    });
  }

  async function bearer() {
    if (!provider || !/^projects\/\d+\/locations\/global\/workloadIdentityPools\/[a-z0-9-]+\/providers\/[a-z0-9-]+$/.test(provider) ||
        !serviceAccount || !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(serviceAccount) ||
        serviceAccount === process.env.FIREBASE_ADMIN_CLIENT_EMAIL ||
        !oidcToken || oidcToken.length > 16_384) throw new DriveMetadataError("unavailable");
    const exchange = await request("https://sts.googleapis.com/v1/token", undefined, {
      audience: "//iam.googleapis.com/" + provider,
      grantType: "urn:ietf:params:oauth:grant-type:token-exchange",
      requestedTokenType: "urn:ietf:params:oauth:token-type:access_token",
      scope: "https://www.googleapis.com/auth/cloud-platform",
      subjectTokenType: "urn:ietf:params:oauth:token-type:jwt",
      subjectToken: oidcToken,
    });
    if (!exchange.ok) throw new DriveMetadataError("unavailable");
    const { access_token } = await exchange.json();
    if (typeof access_token !== "string" || !access_token) throw new DriveMetadataError("unavailable");
    const credentials = await request(
      "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/" + encodeURIComponent(serviceAccount) + ":generateAccessToken",
      access_token, { scope: [metadataScope], lifetime: "600s" },
    );
    if (!credentials.ok) throw new DriveMetadataError("unavailable");
    const { accessToken } = await credentials.json();
    if (typeof accessToken !== "string" || !accessToken) throw new DriveMetadataError("unavailable");
    return accessToken;
  }

  async function drive(url: URL) {
    const response = await request(url, await (access ??= bearer()));
    if (response.status === 404) throw new DriveMetadataError("not_accessible");
    if (response.status === 403) {
      const error = await response.json().catch(() => null);
      const reasons = Array.isArray(error?.error?.errors) ? error.error.errors : [];
      if (reasons.some(({ reason }: { reason?: string }) => [
        "insufficientFilePermissions", "appNotAuthorizedToFile", "notFound", "forbidden",
      ].includes(reason ?? ""))) throw new DriveMetadataError("not_accessible");
    }
    if (!response.ok) throw new DriveMetadataError("unavailable");
    return response.json();
  }

  async function verifyPath(root: string, path: readonly string[]) {
    const chain = [root, ...path];
    if (path.length > MAX_DRIVE_DEPTH || !chain.every(isDriveId) ||
        new Set(chain).size !== chain.length || chain.some(id => blockedRoots.has(id))) throw new DriveMetadataError("outside_root");
    const entries: Entry[] = await Promise.all(chain.map((id) => {
      const url = new URL(endpoint + "/" + id);
      url.searchParams.set("fields", "id,mimeType,parents,trashed");
      return drive(url);
    }));
    for (const [index, item] of entries.entries()) {
      if (item?.id !== chain[index] || item.mimeType !== folderMimeType || item.trashed ||
          (index > 0 && !item.parents?.includes(chain[index - 1]))) {
        throw new DriveMetadataError(index === 0 ? "not_accessible" : "outside_root");
      }
    }
    return chain[chain.length - 1];
  }

  return {
    async verifyFolder(root) { await verifyPath(root, []); },
    async list(root, path, token) {
      const id = await verifyPath(root, path);
      const url = new URL(endpoint);
      url.searchParams.set("q", `'${id}' in parents and trashed = false and mimeType != '${shortcutMimeType}'`);
      url.searchParams.set("fields", "nextPageToken,files(id,name,mimeType,modifiedTime,webViewLink)");
      url.searchParams.set("pageSize", String(DRIVE_PAGE_SIZE));
      url.searchParams.set("orderBy", "folder,name_natural");
      if (token) url.searchParams.set("pageToken", token);
      const result = await drive(url);
      // Fail closed if a folder was moved or its share revoked while listing.
      await verifyPath(root, path);
      const entries: Entry[] = Array.isArray(result?.files) ? result.files.slice(0, DRIVE_PAGE_SIZE) : [];
      const items = entries.flatMap((entry): DriveAssetItem[] => {
        if (!entry || !isDriveId(entry.id) || typeof entry.name !== "string" ||
            typeof entry.mimeType !== "string" || entry.mimeType === shortcutMimeType || blockedRoots.has(entry.id)) return [];
        return [{
          id: entry.id, name: entry.name, mimeType: entry.mimeType,
          modifiedTime: typeof entry.modifiedTime === "string" && Number.isFinite(Date.parse(entry.modifiedTime))
            ? entry.modifiedTime : null,
          webViewLink: safeViewLink(entry.webViewLink),
          folder: entry.mimeType === folderMimeType,
        }];
      });
      return { items, nextToken: typeof result?.nextPageToken === "string" && result.nextPageToken.length <= 2048
        ? result.nextPageToken : null };
    },
  };
}
