import { deepStrictEqual, strictEqual } from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, beforeEach, describe, it } from "node:test";
import { assertFails, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, deleteField, doc, getDoc, getDocs, serverTimestamp, setDoc, updateDoc } from "firebase/firestore";
import {
  createProjectExternalPerformance, deleteProjectExternalPerformance,
  getProjectExternalPerformances, updateProjectExternalPerformance,
} from "../lib/external-performance-store.ts";
import { externalPerformanceToInput } from "../lib/external-performances.ts";
import { DEFAULT_INSERTION_SHIPPING } from "../lib/insertion-shipping.ts";
import { isConflictError } from "../lib/project-revisions.ts";

const emulatorProjectId = "seisakuboard-conflict-test";
const projectId = "external-performance-conflict";
const ownerUid = "external-owner";
const editorUid = "external-editor";
let testEnv;

const base = {
  organizationName: "ティータイム", performanceName: "○○公演",
  startDate: "2026-11-21", endDate: "2026-11-23", venue: "赤いくつ劇場",
  contact: "", contactMethod: "", contactPerson: "", note: "", insertion: null,
};

function firestoreFor(uid) { return testEnv.authenticatedContext(uid).firestore(); }
function context(uid, expectedRevision) { return { actor: { uid, displayName: uid }, expectedRevision }; }
function recordRef(db, id) { return doc(db, "projects", projectId, "externalPerformances", id); }
function logs(db) { return getDocs(collection(db, "projects", projectId, "activityLogs")); }

before(async () => {
  testEnv = await initializeTestEnvironment({ projectId: emulatorProjectId, firestore: { rules: await readFile("firestore.rules", "utf8") } });
});
beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "projects", projectId), { title: "折込管理テスト", memberUids: [ownerUid, editorUid] });
    await setDoc(doc(db, "projects", projectId, "members", ownerUid), { uid: ownerUid, role: "owner" });
    await setDoc(doc(db, "projects", projectId, "members", editorUid), { uid: editorUid, role: "editor" });
  });
});
after(async () => { await testEnv.cleanup(); });

describe("external performance transactions", () => {
  it("round-trips workers and protects them from legacy writes that omit the field", async () => {
    const db = firestoreFor(editorUid);
    const insertion = {
      method: "with_work", dateTimeText: "", insertionDate: "2027-03-07", quantity: "150", postalAddress: "",
      postalRecipient: "", postalArrivalText: "", note: "", status: "confirmed", workers: "田中、西村",
    };
    const id = await createProjectExternalPerformance(projectId, { ...base, insertion }, context(editorUid, 0).actor, db);
    const ref = recordRef(db, id);
    strictEqual((await getDoc(ref)).get("insertion.workers"), "田中、西村");
    await assertFails(updateDoc(ref, { "insertion.workers": deleteField(), revision: 1, updatedAt: serverTimestamp(), updatedByUid: editorUid }));
    await updateProjectExternalPerformance(db, projectId, id, { ...base, insertion: { ...insertion, workers: " " } }, context(editorUid, 0));
    const latest = await getDoc(ref);
    strictEqual(latest.get("insertion.workers"), undefined);
    strictEqual(latest.get("insertion.status"), "confirmed");
    strictEqual(latest.get("insertionEditRevision"), 1);
  });
  it("lets the current editor reopen a cancellation and explicitly remove shipping information", async () => {
    const db = firestoreFor(editorUid);
    const insertion = {
      method: "postal", dateTimeText: "", quantity: "", postalAddress: "", postalRecipient: "", postalArrivalText: "",
      note: "", status: "cancelled", shipping: { ...DEFAULT_INSERTION_SHIPPING, arrivalDate: "2027-01-03" },
    };
    const id = await createProjectExternalPerformance(projectId, { ...base, insertion }, context(editorUid, 0).actor, db);
    await updateProjectExternalPerformance(db, projectId, id, { ...base, insertion: { ...insertion, status: "confirmed" } }, context(editorUid, 0));
    let snapshot = await getDoc(recordRef(db, id));
    strictEqual(snapshot.get("insertion.shipping.arrivalDate"), "2027-01-03");
    strictEqual(snapshot.get("insertionEditRevision"), 1);
    await updateProjectExternalPerformance(db, projectId, id, { ...base, insertion: null }, context(editorUid, 1));
    snapshot = await getDoc(recordRef(db, id));
    strictEqual(snapshot.get("insertion"), null);
    strictEqual(snapshot.get("insertionEditRevision"), 2);
  });

  it("round-trips auto arrival and custom time, then preserves manual dates across method switches", async () => {
    const db = firestoreFor(editorUid);
    const insertion = {
      method: "postal", insertionDate: "2027-03-07", dateTimeText: "", quantity: "150", postalAddress: "",
      postalRecipient: "", postalArrivalText: "既存の補足", note: "", status: "confirmed",
      shipping: { ...DEFAULT_INSERTION_SHIPPING, arrivalWindow: "custom", arrivalWindowText: "15時まで" },
    };
    const id = await createProjectExternalPerformance(projectId, { ...base, insertion }, context(editorUid, 0).actor, db);
    const reload = async () => externalPerformanceToInput((await getProjectExternalPerformances(projectId, db))[0]);
    let current = await reload();
    strictEqual(current.insertion.shipping.arrivalMode, "auto");
    strictEqual(current.insertion.shipping.arrivalDate, "2027-03-07");
    strictEqual(current.insertion.shipping.arrivalWindowText, "15時まで");
    await updateProjectExternalPerformance(db, projectId, id, { ...current, insertion: {
      ...current.insertion, insertionDate: "2027-03-10",
    } }, context(editorUid, 0));
    current = await reload();
    strictEqual(current.insertion.shipping.arrivalDate, "2027-03-10");
    await updateProjectExternalPerformance(db, projectId, id, { ...current, insertion: {
      ...current.insertion, method: "with_work", shipping: { ...current.insertion.shipping,
        arrivalMode: "manual", overrideDate: "2027-03-05", arrivalWindow: "morning",
      },
    } }, context(editorUid, 1));
    current = await reload();
    await updateProjectExternalPerformance(db, projectId, id, { ...current, insertion: {
      ...current.insertion, method: "postal", insertionDate: "2027-03-12",
    } }, context(editorUid, 2));
    current = await reload();
    strictEqual(current.insertion.shipping.arrivalMode, "manual");
    strictEqual(current.insertion.shipping.arrivalDate, "2027-03-10");
    strictEqual(current.insertion.shipping.overrideDate, "2027-03-05");
    strictEqual(current.insertion.shipping.arrivalWindowText, undefined);
    strictEqual(current.insertion.postalArrivalText, "既存の補足");
  });

  it("creates a candidate, adds and removes insertion details, and deletes atomically with safe logs", async () => {
    const db = firestoreFor(ownerUid);
    const id = await createProjectExternalPerformance(projectId, base, context(ownerUid, 0).actor, db);
    let current = (await getProjectExternalPerformances(projectId, db))[0];
    strictEqual(current.id, id);
    strictEqual(current.insertion, null);

    await updateProjectExternalPerformance(db, projectId, id, {
      ...externalPerformanceToInput(current),
      insertion: {
        method: "with_work", dateTimeText: "11/20 18時頃", quantity: "",
        postalAddress: "", postalRecipient: "", postalArrivalText: "", note: "", status: "contacted",
      },
    }, context(ownerUid, current.revision));
    current = (await getProjectExternalPerformances(projectId, db))[0];
    strictEqual(Object.hasOwn(current.insertion ?? {}, "quantity"), false);
    strictEqual(externalPerformanceToInput(current).insertion?.quantity, "");

    await updateProjectExternalPerformance(db, projectId, id, {
      ...externalPerformanceToInput(current), insertion: { ...externalPerformanceToInput(current).insertion, quantity: "300" },
    }, context(ownerUid, current.revision));
    current = (await getProjectExternalPerformances(projectId, db))[0];
    strictEqual(current.insertion?.quantity, 300);
    await updateProjectExternalPerformance(db, projectId, id, {
      ...externalPerformanceToInput(current), insertion: { ...externalPerformanceToInput(current).insertion, quantity: "" },
    }, context(ownerUid, current.revision));
    current = (await getProjectExternalPerformances(projectId, db))[0];
    strictEqual(Object.hasOwn(current.insertion ?? {}, "quantity"), false);

    await updateProjectExternalPerformance(db, projectId, id, { ...externalPerformanceToInput(current), insertion: null }, context(ownerUid, current.revision));
    current = (await getProjectExternalPerformances(projectId, db))[0];
    strictEqual(current.insertion, null);
    await deleteProjectExternalPerformance(db, projectId, id, context(ownerUid, current.revision));
    strictEqual((await getDoc(recordRef(db, id))).exists(), false);

    const entries = (await logs(db)).docs.map((entry) => entry.data());
    deepStrictEqual(entries.map(({ action }) => action).sort(), ["create", "delete", "update", "update", "update", "update"]);
    strictEqual(entries.some((entry) => JSON.stringify(entry).includes("11/20 18時頃")), false);
    strictEqual(entries.some((entry) => entry.changedFields.includes("折込情報追加")), true);
    strictEqual(entries.some((entry) => entry.changedFields.includes("折込情報削除")), true);
  });

  it("rejects stale updates without overwriting the winning editor or creating an extra log", async () => {
    const ownerDb = firestoreFor(ownerUid);
    const editorDb = firestoreFor(editorUid);
    const id = await createProjectExternalPerformance(projectId, base, context(ownerUid, 0).actor, ownerDb);
    const original = (await getProjectExternalPerformances(projectId, ownerDb))[0];
    await updateProjectExternalPerformance(ownerDb, projectId, id, { ...externalPerformanceToInput(original), venue: "会場A" }, context(ownerUid, 0));
    try {
      await updateProjectExternalPerformance(editorDb, projectId, id, { ...externalPerformanceToInput(original), venue: "会場B" }, context(editorUid, 0));
      throw new Error("ConflictError was not thrown");
    } catch (error) { strictEqual(isConflictError(error), true); }
    strictEqual((await getDoc(recordRef(ownerDb, id))).data()?.venue, "会場A");
    strictEqual((await logs(ownerDb)).size, 2);
  });

  it("returns manual registrations in date order and re-sorts after a date edit", async () => {
    const db = firestoreFor(ownerUid);
    const laterId = await createProjectExternalPerformance(projectId, {
      ...base, performanceName: "後の公演", startDate: "2026-12-10", endDate: "2026-12-12",
    }, context(ownerUid, 0).actor, db);
    const earlyLongId = await createProjectExternalPerformance(projectId, {
      ...base, performanceName: "早い長期公演", startDate: "2026-11-10", endDate: "2026-11-15",
    }, context(ownerUid, 0).actor, db);
    const earlyShortId = await createProjectExternalPerformance(projectId, {
      ...base, performanceName: "早い短期公演", startDate: "2026-11-10", endDate: "2026-11-12",
    }, context(ownerUid, 0).actor, db);
    const undatedId = await createProjectExternalPerformance(projectId, {
      ...base, performanceName: "日程未定公演", startDate: "", endDate: "2026-12-20",
    }, context(ownerUid, 0).actor, db);

    let records = await getProjectExternalPerformances(projectId, db);
    deepStrictEqual(records.map(({ id }) => id), [earlyShortId, earlyLongId, laterId, undatedId]);
    const later = records.find(({ id }) => id === laterId);
    await updateProjectExternalPerformance(db, projectId, laterId, {
      ...externalPerformanceToInput(later), startDate: "2026-10-01", endDate: "2026-10-02",
    }, context(ownerUid, later.revision));
    records = await getProjectExternalPerformances(projectId, db);
    deepStrictEqual(records.map(({ id }) => id), [laterId, earlyShortId, earlyLongId, undatedId]);
  });

  it("deletes the nested insertion with its parent document", async () => {
    const db = firestoreFor(editorUid);
    const id = await createProjectExternalPerformance(projectId, { ...base, insertion: {
      method: "postal", dateTimeText: "11/19必着", quantity: "500", postalAddress: "送付先",
      postalRecipient: "担当者様", postalArrivalText: "午前", note: "", status: "contacted",
    } }, context(editorUid, 0).actor, db);
    await deleteProjectExternalPerformance(db, projectId, id, context(editorUid, 0));
    strictEqual((await getDoc(recordRef(db, id))).exists(), false);
  });
});
