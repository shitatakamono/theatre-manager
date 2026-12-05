import type { Firestore } from "firebase-admin/firestore";
import { isDriveId, type DriveFolderRecord } from "../drive-shared-assets.ts";
import type { DriveFolderStore, DriveProjectRole } from "./drive-folder-handler.ts";

function membership(project: FirebaseFirestore.DocumentSnapshot, member: FirebaseFirestore.DocumentSnapshot, uid: string) {
  const memberUids = project.data()?.memberUids;
  const role = member.data()?.role;
  return Array.isArray(memberUids) && memberUids.includes(uid) && member.data()?.uid === uid &&
    (role === "owner" || role === "editor" || role === "viewer") ? role as DriveProjectRole : null;
}

function record(doc: FirebaseFirestore.DocumentSnapshot): DriveFolderRecord | null {
  const data = doc.data();
  return data && isDriveId(doc.id) && typeof data.name === "string" && typeof data.revision === "string" &&
    (data.audience === "editors" || data.audience === "members")
    ? { id: doc.id, name: data.name, audience: data.audience, revision: data.revision } : null;
}

export function createDriveFolderStore(db: Firestore): DriveFolderStore {
  const project = (id: string) => db.collection("projects").doc(id);
  const folders = (id: string) => project(id).collection("driveFolders");
  return {
    async role(id, uid) {
      const refs = project(id);
      const [show, user] = await db.getAll(refs, refs.collection("members").doc(uid));
      return membership(show, user, uid);
    },
    async all(id) {
      return (await folders(id).limit(20).get()).docs.map(record)
        .filter((item) => item !== null).sort((a, b) => a.name.localeCompare(b.name, "ja"));
    },
    async get(id, folder) { return record(await folders(id).doc(folder).get()); },
    async mutate(id, uid, change) {
      const show = project(id);
      const collection = folders(id);
      return db.runTransaction(async (tx) => {
        const [parent, owner] = await tx.getAll(show, show.collection("members").doc(uid));
        if (membership(parent, owner, uid) !== "owner") return "forbidden";
        if (change.kind === "remove") {
          const ref = collection.doc(change.id);
          if ((await tx.get(ref)).data()?.revision !== change.revision) return "conflict";
          tx.delete(ref);
          return "ok";
        }
        const next = collection.doc(change.record.id);
        const previous = change.previousId ? collection.doc(change.previousId) : null;
        if (previous) {
          if ((await tx.get(previous)).data()?.revision !== change.previousRevision) return "conflict";
          if (previous.id !== next.id && (await tx.get(next)).exists) return "conflict";
          if (previous.id !== next.id) tx.delete(previous);
        } else {
          if ((await tx.get(next)).exists) return "conflict";
          if ((await tx.get(collection.limit(20))).size >= 20) return "limit";
        }
        const { name, audience, revision } = change.record;
        tx.set(next, { name, audience, revision });
        return "ok";
      });
    },
  };
}
