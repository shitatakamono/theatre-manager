import { readFile } from "node:fs/promises";
import { deepStrictEqual, rejects, strictEqual } from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, doc, getDoc, getDocs, setDoc } from "firebase/firestore";
import { getProductionActivityDefinition, getVenueActivityDefinition } from "../lib/activity.ts";
import { isConflictError, runProjectRevisionTransaction } from "../lib/project-revisions.ts";
import {
  buildProductionTaskTransitionEvents,
  createCustomTaskWithEvent,
  deleteCustomTaskWithEvent,
  toggleCustomTaskWithEvent,
  updateCustomTaskWithEvent,
  withProductionBlock,
} from "../lib/task-events.ts";
import { buildProductionTaskViews, toCustomProductionTask } from "../lib/production-task-view.ts";
import { normalizeFlyer } from "../lib/production-management.ts";
import { normalizeVenueManagement } from "../lib/venue-management.ts";
import { getTaskDeadlineWarning } from "../lib/task-view.ts";
import { removeUndefinedValues } from "../lib/firestore-values.ts";
import { normalizeLegacyFlyerDistribution } from "../lib/flyers.ts";

const emulatorProjectId = "seisakuboard-conflict-test";
const projectId = "task-events-project";
const ownerUid = "task-events-owner";
const editorUid = "task-events-editor";
const viewerUid = "task-events-viewer";
let testEnv;

function firestoreFor(uid) {
  return testEnv.authenticatedContext(uid).firestore();
}

async function seedProject() {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "projects", projectId), {
      title: "Task event test",
      memberUids: [ownerUid, editorUid, viewerUid],
      performances: [{ id: "show-a", date: "2026-11-15", startTime: "13:00" }],
      production: { flyer: { information: { proofread: false }, specifications: { designer: "A" } } },
    });
    await setDoc(doc(db, "projects", projectId, "members", ownerUid), { uid: ownerUid, role: "owner" });
    await setDoc(doc(db, "projects", projectId, "members", editorUid), { uid: editorUid, role: "editor" });
    await setDoc(doc(db, "projects", projectId, "members", viewerUid), { uid: viewerUid, role: "viewer" });
  });
}

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: emulatorProjectId,
    firestore: { rules: await readFile("firestore.rules", "utf8") },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await seedProject();
});

after(async () => {
  await testEnv.cleanup();
});

describe("task event writes", () => {
  it("keeps legacy flyer distribution separate from common planning and preserves history on cleanup", async () => {
    const owner = firestoreFor(ownerUid);
    const read = async () => (await getDoc(doc(firestoreFor(viewerUid), "projects", projectId))).data();
    const save = (block, input, revision, uid) => {
      const value = removeUndefinedValues(block === "flyer" ? normalizeLegacyFlyerDistribution(input) : input);
      return runProjectRevisionTransaction({
        firestore: firestoreFor(uid), projectId, revisionKey: "flyer", expectedRevision: revision,
        updates: { [`production.flyer.${block}`]: value }, nextValue: value,
        readCurrentValue: (record) => record.production?.flyer?.[block],
        actor: { uid, displayName: uid }, activity: getProductionActivityDefinition("flyer", block),
        buildTaskEvents: (record) => buildProductionTaskTransitionEvents({
          projectId, beforeProject: record, afterProject: withProductionBlock(record, "flyer", block, value),
          section: "flyer", userUid: uid,
        }),
      });
    };
    const plan = { venue: true, other: "協力団体", note: "共通の備考" };
    await save("distribution", { ...plan, distributionStartDate: "2026-11-01" }, 0, ownerUid);
    await save("distribution", { ...plan, distributionStartDate: "2026-11-01", started: true }, 1, ownerUid);
    const flyer = { enabled: true, name: "旧チラシ", distributionPlannedDate: "2026-11-02", distributionChannels: { dm: true } };
    await save("flyer", flyer, 2, ownerUid);
    await save("flyer", { ...flyer, distributionStartedDate: "2026-11-03" }, 3, editorUid);
    await rejects(() => save("flyer", flyer, 3, ownerUid), isConflictError);
    const current = await read();
    const oldEditorValue = normalizeFlyer(current.production.flyer).flyer;
    await save("flyer", { ...oldEditorValue, quantity: 200 }, 4, ownerUid);
    strictEqual((await read()).production.flyer.flyer.distributionStartedDate, "2026-11-03");
    await save("distribution", plan, 5, editorUid);
    await save("flyer", { ...flyer, quantity: 200 }, 6, editorUid);
    const result = await read();
    deepStrictEqual(result.production.flyer.distribution, plan);
    const distribution = buildProductionTaskViews({ id: projectId, data: result, production: result.production }, [])
      .filter((task) => task.id.endsWith(":distribution"));
    deepStrictEqual(distribution.map((task) => [task.id, task.status, getTaskDeadlineWarning(task, "2026-12-01")]),
      [["standard:flyer:flyer:distribution", "not-started", "overdue"]]);
    const events = (await getDocs(collection(owner, "projects", projectId, "taskEvents"))).docs.map((entry) => entry.data());
    deepStrictEqual(events.filter((event) => event.taskId === "standard:flyer:flyer:distribution").map((event) => event.eventType).sort(),
      ["taskCompleted", "taskReopened"]);
    strictEqual(events.filter((event) => event.taskId === "standard:flyer:distribution").length, 1);
    const logs = (await getDocs(collection(owner, "projects", projectId, "activityLogs"))).docs.map((entry) => entry.data());
    strictEqual(logs.filter(({ changedFields }) => changedFields?.includes("配布開始予定日") && changedFields?.includes("配布開始の確認")).length, 1);
  });

  it("saves source completion, preserves dates and history, and rejects a stale legacy edit or viewer write", async () => {
    const projectRef = (db) => doc(db, "projects", projectId);
    const viewerDb = firestoreFor(viewerUid);
    const read = async () => (await getDoc(projectRef(viewerDb))).data();
    const meeting = { loadIn: { dateTime: "2026-11-13T09:00", vehicleType: "ワゴン" },
      loadOut: { dateTime: "2026-11-16T20:00", note: "裏口" } };
    const distribution = { distributionStartDate: "2026-11-01", venue: true };
    const save = (section, block, input, revision, uid) => {
      const value = removeUndefinedValues(input);
      return runProjectRevisionTransaction({
        firestore: firestoreFor(uid), projectId, revisionKey: section, expectedRevision: revision,
        updates: { [`production.${section}.${block}`]: value }, nextValue: value,
        readCurrentValue: (record) => record.production?.[section]?.[block],
        actor: { uid, displayName: uid },
        activity: section === "venue" ? getVenueActivityDefinition(block) : getProductionActivityDefinition(section, block),
        buildTaskEvents: (record) => buildProductionTaskTransitionEvents({
          projectId, beforeProject: record, afterProject: withProductionBlock(record, section, block, value), section, userUid: uid,
        }),
      });
    };
    await save("venue", "meeting", meeting, 0, ownerUid);
    await save("flyer", "distribution", distribution, 0, ownerUid);
    await save("venue", "meeting", { loadIn: { ...meeting.loadIn, completed: true }, loadOut: { ...meeting.loadOut, completed: true } }, 1, editorUid);
    await save("flyer", "distribution", { ...distribution, started: true }, 1, editorUid);
    await rejects(() => save("venue", "meeting", { ...meeting, note: "旧画面" }, 1, ownerUid), isConflictError);
    await rejects(() => save("flyer", "distribution", { ...distribution, note: "旧画面" }, 1, ownerUid), isConflictError);
    await rejects(() => save("flyer", "distribution", { ...distribution, started: false }, 2, viewerUid));

    // The old editors normalize and spread the freshly loaded nested maps on unrelated edits.
    const current = await read();
    const legacyMeeting = normalizeVenueManagement(current.production.venue).meeting;
    const legacyDistribution = normalizeFlyer(current.production.flyer).distribution;
    await save("venue", "meeting", { ...legacyMeeting, note: "搬入経路確認" }, 2, ownerUid);
    await save("flyer", "distribution", { ...legacyDistribution, note: "配布計画確認" }, 2, ownerUid);
    const confirmed = await read();
    strictEqual(confirmed.production.venue.meeting.loadIn.vehicleType, "ワゴン");
    strictEqual(confirmed.production.venue.meeting.loadOut.note, "裏口");
    strictEqual(confirmed.production.flyer.distribution.venue, true);
    const ids = ["standard:venue:meeting:load-in", "standard:venue:meeting:load-out", "standard:flyer:distribution"];
    const targets = (record) => buildProductionTaskViews({ id: projectId, data: { performances: record.performances }, production: record.production }, [])
      .filter(({ id }) => ids.includes(id));
    deepStrictEqual(targets(confirmed).map((task) => [task.status, task.dueDate, getTaskDeadlineWarning(task, "2026-12-01")]), [
      ["complete", "2026-11-13", "none"], ["complete", "2026-11-16", "none"], ["complete", "2026-11-01", "none"],
    ]);

    await save("venue", "meeting", { loadIn: { ...meeting.loadIn, dateTime: "2026-12-04T09:00", completed: false }, loadOut: { ...meeting.loadOut, completed: false } }, 3, editorUid);
    await save("flyer", "distribution", { ...distribution, started: false }, 3, editorUid);
    deepStrictEqual(targets(await read()).map((task) => [task.status, getTaskDeadlineWarning(task, "2026-12-01")]), [
      ["not-started", "within7Days"], ["not-started", "overdue"], ["not-started", "overdue"],
    ]);
    const events = (await getDocs(collection(firestoreFor(editorUid), "projects", projectId, "taskEvents"))).docs.map((entry) => entry.data());
    strictEqual(events.length, 6);
    for (const id of ids) {
      deepStrictEqual(events.filter((event) => event.taskId === id).map((event) => event.eventType).sort(), ["taskCompleted", "taskReopened"]);
    }
  });
  it("saves independent merchandise tasks and their history with the current rules", async () => {
    const editorDb = firestoreFor(editorUid);
    const id = await createCustomTaskWithEvent(editorDb, projectId, {
      title: "物販の準備", category_parent: "制作", category_child: "物販",
    }, editorUid);
    await toggleCustomTaskWithEvent(editorDb, projectId, id, true, editorUid);
    const viewerDb = firestoreFor(viewerUid);
    const snapshot = await getDoc(doc(viewerDb, "projects", projectId, "tasks", id));
    strictEqual(toCustomProductionTask(projectId, { id, ...snapshot.data() }).section, "merchandise");
    const events = (await getDocs(collection(editorDb, "projects", projectId, "taskEvents"))).docs.map((entry) => entry.data());
    strictEqual(events.length, 2);
    strictEqual(events.every(({ section, taskId }) => section === null && taskId === `custom:${id}`), true);
  });
  it("atomically records custom creation, completion, and reopening", async () => {
    const db = firestoreFor(ownerUid);
    const taskId = await createCustomTaskWithEvent(db, projectId, {
      title: "追加作業",
      category_parent: "会場",
    }, ownerUid);
    await toggleCustomTaskWithEvent(db, projectId, taskId, true, ownerUid);
    await toggleCustomTaskWithEvent(db, projectId, taskId, false, ownerUid);

    const events = (await getDocs(collection(db, "projects", projectId, "taskEvents"))).docs.map((entry) => entry.data());
    strictEqual(events.length, 3);
    strictEqual(events.filter((event) => event.eventType === "taskCreated").length, 1);
    strictEqual(events.filter((event) => event.eventType === "taskCompleted").length, 1);
    strictEqual(events.filter((event) => event.eventType === "taskReopened").length, 1);
    strictEqual(events.every((event) => event.taskId === `custom:${taskId}` && event.userUid === ownerUid), true);
    strictEqual(events.every((event) => event.occurredAt != null), true);
  });

  it("stores, edits, and deletes a detailed additional task with matching events", async () => {
    const db = firestoreFor(editorUid);
    const taskId = await createCustomTaskWithEvent(db, projectId, {
      title: "他劇団の公演情報を集めてまとめる", category_parent: "制作", category_child: "DM・折込", dueDate: "2026-11-20",
      status: "not-started", priority: "normal", assigneeUid: "", assigneeName: "", note: "候補をまとめる",
    }, editorUid);
    await updateCustomTaskWithEvent(db, projectId, taskId, {
      title: "他劇団の公演情報を集める", category_parent: "制作", category_child: "DM・折込", dueDate: "2026-11-21",
      status: "in-progress", priority: "high", assigneeUid: editorUid, assigneeName: "Editor", note: "更新後",
    }, editorUid);
    await updateCustomTaskWithEvent(db, projectId, taskId, {
      title: "他劇団の公演情報を集める", category_parent: "制作", category_child: "DM・折込", dueDate: "2026-11-21",
      status: "in-progress", priority: "high", assigneeUid: editorUid, assigneeName: "Editor", note: "メモだけ更新",
    }, editorUid);
    await updateCustomTaskWithEvent(db, projectId, taskId, {
      title: "他劇団の公演情報を集める", category_parent: "制作", category_child: "DM・折込", dueDate: "2026-11-21",
      status: "in-progress", priority: "high", assigneeUid: editorUid, assigneeName: "Editor", note: "メモだけ更新",
    }, editorUid);
    const taskSnapshot = await getDocs(collection(db, "projects", projectId, "tasks"));
    strictEqual(taskSnapshot.docs[0].data().source, "custom");
    strictEqual(taskSnapshot.docs[0].data().priority, "high");
    strictEqual(taskSnapshot.docs[0].data().assigneeUid, editorUid);
    strictEqual(toCustomProductionTask(projectId, { id: taskId, ...taskSnapshot.docs[0].data() }).section, "dm");
    await deleteCustomTaskWithEvent(db, projectId, taskId, editorUid);
    strictEqual((await getDocs(collection(db, "projects", projectId, "tasks"))).empty, true);
    const events = (await getDocs(collection(db, "projects", projectId, "taskEvents"))).docs.map((entry) => entry.data());
    const statusEvent = events.find((event) => event.eventType === "statusChanged");
    strictEqual(statusEvent?.changes?.title?.before, "他劇団の公演情報を集めてまとめる");
    strictEqual(statusEvent?.changes?.title?.after, "他劇団の公演情報を集める");
    strictEqual(statusEvent?.changes?.dueDate?.after, "2026-11-21");
    strictEqual(statusEvent?.changes?.priority?.after, "high");
    strictEqual(statusEvent?.changes?.assigneeUid?.after, editorUid);
    strictEqual(JSON.stringify(statusEvent).includes("候補をまとめる"), false);
    const noteOnlyEvent = events.find((event) => event.eventType === "taskUpdated");
    strictEqual(noteOnlyEvent?.changes, undefined);
    strictEqual(events.filter((event) => event.eventType === "taskUpdated").length, 1);
    strictEqual(events.some((event) => event.eventType === "taskDeleted"), true);
  });

  it("creates, changes, preserves, and explicitly clears a related view", async () => {
    const db = firestoreFor(ownerUid);
    const taskId = await createCustomTaskWithEvent(db, projectId, {
      title: "折込先を確認", relatedView: "external-performances",
    }, ownerUid);
    const ref = doc(db, "projects", projectId, "tasks", taskId);
    strictEqual((await getDoc(ref)).data()?.relatedView, "external-performances");

    await updateCustomTaskWithEvent(db, projectId, taskId, {
      title: "折込先を再確認", note: "関連画面は維持する",
    }, ownerUid);
    strictEqual((await getDoc(ref)).data()?.relatedView, "external-performances");

    await updateCustomTaskWithEvent(db, projectId, taskId, {
      title: "DMを確認", relatedView: "production-dm",
    }, ownerUid);
    strictEqual((await getDoc(ref)).data()?.relatedView, "production-dm");

    await updateCustomTaskWithEvent(db, projectId, taskId, {
      title: "リンクなし", relatedView: "",
    }, ownerUid);
    strictEqual((await getDoc(ref)).data()?.relatedView, undefined);
    const events = await getDocs(collection(db, "projects", projectId, "taskEvents"));
    strictEqual(events.docs.filter((entry) => entry.data().eventType === "taskUpdated").length, 3);
  });

  it("serializes concurrent custom edits and records both actual transitions", async () => {
    const db = firestoreFor(ownerUid);
    const taskId = await createCustomTaskWithEvent(db, projectId, { title: "同時編集前" }, ownerUid);
    await Promise.all([
      updateCustomTaskWithEvent(db, projectId, taskId, { title: "同時編集A" }, ownerUid),
      updateCustomTaskWithEvent(db, projectId, taskId, { title: "同時編集B" }, ownerUid),
    ]);

    const events = (await getDocs(collection(db, "projects", projectId, "taskEvents"))).docs
      .map((entry) => entry.data())
      .filter((event) => event.eventType === "taskUpdated");
    strictEqual(events.length, 2);
    const transitions = events.map((event) => `${event.changes?.title?.before}->${event.changes?.title?.after}`);
    strictEqual(transitions.some((value) => value === "同時編集前->同時編集A" || value === "同時編集前->同時編集B"), true);
    strictEqual(transitions.some((value) => value === "同時編集A->同時編集B" || value === "同時編集B->同時編集A"), true);
  });

  it("updates a legacy task without removing its untouched legacy fields", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), "projects", projectId, "tasks", "legacy-task"), {
        title: "旧タスク", stage: "前期", category_parent: "制作", category_child: "広報",
        done: false, deadline: "2026-11-01", responsible: "旧担当", legacyMarker: "keep",
      });
    });
    const db = firestoreFor(editorUid);
    await updateCustomTaskWithEvent(db, projectId, "legacy-task", {
      title: "旧タスク更新", category_parent: "制作", relatedView: "production-assets",
    }, editorUid);
    const data = (await getDoc(doc(db, "projects", projectId, "tasks", "legacy-task"))).data();
    strictEqual(data?.legacyMarker, "keep");
    strictEqual(data?.deadline, "2026-11-01");
    strictEqual(data?.relatedView, "production-assets");
  });

  it("rejects viewer writes and refuses to delete a non-custom task document", async () => {
    await rejects(() => createCustomTaskWithEvent(firestoreFor(ownerUid), projectId, { title: "  " }, ownerUid));
    await rejects(() => createCustomTaskWithEvent(firestoreFor(viewerUid), projectId, { title: "作成不可" }, viewerUid));
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), "projects", projectId, "tasks", "standard-copy"), {
        title: "定型タスク", source: "standard", done: false,
      });
    });
    await rejects(() => deleteCustomTaskWithEvent(firestoreFor(ownerUid), projectId, "standard-copy", ownerUid));
    strictEqual((await getDocs(collection(firestoreFor(ownerUid), "projects", projectId, "tasks"))).size, 1);
  });

  it("records only standard task status changes in the revision transaction", async () => {
    const db = firestoreFor(editorUid);
    async function save(block, value, expectedRevision) {
      return runProjectRevisionTransaction({
        firestore: db,
        projectId,
        revisionKey: "flyer",
        expectedRevision,
        updates: { [`production.flyer.${block}`]: value },
        nextValue: value,
        readCurrentValue: (project) => project.production?.flyer?.[block],
        actor: { uid: editorUid, displayName: "Editor" },
        activity: getProductionActivityDefinition("flyer", block),
        buildTaskEvents: (project) => buildProductionTaskTransitionEvents({
          projectId,
          beforeProject: project,
          afterProject: withProductionBlock(project, "flyer", block, value),
          section: "flyer",
          userUid: editorUid,
        }),
      });
    }

    const settings = await save("specifications", { designer: "B" }, 0);
    strictEqual(settings.revision, 1);
    strictEqual((await getDocs(collection(db, "projects", projectId, "taskEvents"))).size, 0);

    const completion = await save("information", { proofread: true }, 1);
    strictEqual(completion.revision, 2);
    const events = await getDocs(collection(db, "projects", projectId, "taskEvents"));
    strictEqual(events.size, 1);
    strictEqual(events.docs[0].data().taskId, "standard:flyer:information:proofread");
    strictEqual(events.docs[0].data().eventType, "taskCompleted");
  });

  it("saves the reception merchandise checklist and its history under the source section", async () => {
    const db = firestoreFor(editorUid);
    const save = (value, expectedRevision) => runProjectRevisionTransaction({
      firestore: db,
      projectId,
      revisionKey: "reception",
      expectedRevision,
      updates: { "production.reception.merchandise": value },
      nextValue: value,
      readCurrentValue: (record) => record.production?.reception?.merchandise,
      actor: { uid: editorUid, displayName: "Editor" },
      activity: getProductionActivityDefinition("reception", "merchandise"),
      buildTaskEvents: (record) => buildProductionTaskTransitionEvents({
        projectId, beforeProject: record, afterProject: withProductionBlock(record, "reception", "merchandise", value),
        section: "reception", userUid: editorUid,
      }),
    });
    await save({ enabled: true, productRegistration: false }, 0);
    await save({ enabled: true, productRegistration: true }, 1);
    const { docs } = await getDocs(collection(db, "projects", projectId, "taskEvents"));
    strictEqual(docs.length, 1);
    strictEqual(docs[0].data().taskId, "standard:reception:merchandise:productRegistration");
    strictEqual(docs[0].data().section, "reception");
    strictEqual(docs[0].data().eventType, "taskCompleted");
  });

  it("atomically records explicit dynamic task creation and deletion", async () => {
    const db = firestoreFor(editorUid);
    async function save(documents, expectedRevision) {
      return runProjectRevisionTransaction({
        firestore: db,
        projectId,
        revisionKey: "venue",
        expectedRevision,
        updates: { "production.venue.documents": documents },
        nextValue: documents,
        readCurrentValue: (project) => project.production?.venue?.documents,
        actor: { uid: editorUid, displayName: "Editor" },
        activity: getVenueActivityDefinition("documents"),
        buildTaskEvents: (project) => buildProductionTaskTransitionEvents({
          projectId,
          beforeProject: project,
          afterProject: withProductionBlock(project, "venue", "documents", documents),
          section: "venue",
          userUid: editorUid,
        }),
      });
    }

    const documentTask = [{ id: "document-a", name: "消防署提出", submitted: false }];
    await save(documentTask, 0);
    await save([], 1);
    const events = (await getDocs(collection(db, "projects", projectId, "taskEvents"))).docs.map((entry) => entry.data());
    strictEqual(events.length, 2);
    strictEqual(events.some((event) => event.eventType === "taskCreated"), true);
    strictEqual(events.some((event) => event.eventType === "taskDeleted"), true);
    strictEqual(events.every((event) => event.taskId === "standard:venue:documents:document-a"), true);
  });
});
