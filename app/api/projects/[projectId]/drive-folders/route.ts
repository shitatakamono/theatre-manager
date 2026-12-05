import { adminAuth, adminDb } from "@/lib/server/firebase-admin";
import { approvedDriveFolders, createDriveFolderHandler } from "@/lib/server/drive-folder-handler";
import { createDriveFolderStore } from "@/lib/server/drive-folder-store";
import { createDriveMetadata } from "@/lib/server/drive-metadata";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return createDriveFolderHandler({
    verify: async token => (await adminAuth.verifyIdToken(token, true)).uid,
    store: createDriveFolderStore(adminDb),
    approved: project => approvedDriveFolders(process.env.DRIVE_ASSETS_APPROVED_FOLDERS, project),
    drive: (incoming, project) => createDriveMetadata({
      blockedRoots: approvedDriveFolders(process.env.DRIVE_ASSETS_APPROVED_FOLDERS, project, true),
      provider: process.env.DRIVE_ASSETS_WIF_PROVIDER,
      serviceAccount: process.env.DRIVE_ASSETS_SERVICE_ACCOUNT,
      oidcToken: incoming.headers.get("x-vercel-oidc-token"),
    }),
    cursorSecret: process.env.DRIVE_ASSETS_CURSOR_SECRET,
  })(request, projectId);
}
