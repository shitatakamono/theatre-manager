import { deepStrictEqual, strictEqual } from "node:assert/strict";
import { describe, it } from "node:test";
import { readFile } from "node:fs/promises";
import {
  aggregateTaskWarning,
  buildTaskCreateInput,
  DEFAULT_TASK_LIST_PREFERENCES,
  filterAndSortTasks,
  filterTasks,
  formatTaskDueDate,
  getTaskDeadlineWarning,
  getTaskProgressStatus,
  getTaskSection,
  hasConflictingTaskProgress,
  hasTaskListPreferences,
  parseTaskListPreferences,
  sortTasks,
  sortTasksByDeadline,
  taskFilterExclusion,
} from "../lib/task-view.ts";
import {
  buildProductionTaskViews,
  canToggleProductionTask,
  getFlyerRecordTaskId,
  toCustomProductionTask,
} from "../lib/production-task-view.ts";
import { STANDARD_ACCOUNTING_TASKS } from "../lib/production-management.ts";
import { mergeBuiltInTaskCategories } from "../lib/task-categories.ts";

const viewTask = (id, values = {}) => ({
  id,
  source: "standard",
  section: "web",
  sectionLabel: "WEB／SNS",
  title: id,
  status: "not-started",
  dueDate: null,
  assignee: null,
  assigneeUid: null,
  note: null,
  custom: false,
  editTarget: "/projects/p1/production/web",
  customTaskId: null,
  ...values,
});

const project = (production = {}) => ({
  id: "p1",
  data: { performances: [{ id: "show-1", date: "2026-11-15", startTime: "13:00" }] },
  production,
});

const flyer = (id, values = {}) => ({
  id,
  name: id,
  enabled: true,
  revision: 0,
  createdByUid: "owner",
  updatedByUid: "owner",
  ...values,
});

describe("task list search and preferences", () => {
  const today = "2026-12-08";
  const user = { uid: "u1", displayName: "担当者" };
  const pending = viewTask("pending", {
    title: "チラシのＰＤＦを確認", status: "in-progress", dueDate: "2026-12-10",
    section: "flyer", assigneeUid: "u1",
  });
  const complete = viewTask("complete", { ...pending, id: "complete", status: "complete" });

  it("searches only the task title and ignores case, width and surrounding whitespace", () => {
    const tasks = [pending, viewTask("note-only", { note: "チラシのPDFを確認" })];
    for (const query of ["  ｐｄＦ　", "ﾁﾗｼ", "確認"]) {
      deepStrictEqual(filterAndSortTasks(tasks, "all", "all", "deadline-asc", user, today, { query }), [pending]);
    }
    deepStrictEqual(filterAndSortTasks(tasks, "all", "all", "deadline-asc", user, today, { query: "　 " }), tasks);
  });

  it("combines target, section, title and progress without changing conflicting selections", () => {
    const tasks = [pending, complete, viewTask("different-user", { ...pending, id: "different-user", assigneeUid: "u2" })];
    const conditions = { ...DEFAULT_TASK_LIST_PREFERENCES, query: "PDF", progress: "in-progress", filter: "mine", section: "flyer" };
    deepStrictEqual(filterAndSortTasks(tasks, conditions.filter, conditions.section, conditions.sort, user, today, conditions), [pending]);
    for (const filter of ["incomplete", "due-soon"]) {
      const conflict = { ...conditions, filter, progress: "complete" };
      strictEqual(hasConflictingTaskProgress(conflict), true);
      deepStrictEqual(filterAndSortTasks(tasks, conflict.filter, conflict.section, conflict.sort, user, today, conflict), []);
    }
    strictEqual(hasConflictingTaskProgress(conditions), false);
    strictEqual(taskFilterExclusion(conditions, user, today)(complete), "進捗状況");
    strictEqual(taskFilterExclusion(conditions, user, today)(pending), null);
  });

  it("sorts in roadmap section order, keeping undated tasks last in each section and stable ties", () => {
    const sections = ["venue", "flyer", "dm", "web", "tickets", "reception", "accounting", "merchandise", null];
    const tasks = sections.toReversed().map((section) => viewTask(String(section), { section }));
    tasks.push(
      viewTask("first", { section: "flyer", dueDate: "2026-12-10" }),
      viewTask("later", { section: "flyer", dueDate: "2026-12-11" }),
      viewTask("second", { section: "flyer", dueDate: "2026-12-10" }),
      viewTask("other-dated", { section: null, dueDate: "2026-01-01" }),
    );
    deepStrictEqual(sortTasks(tasks, "section").map(({ id }) => id),
      ["venue", "first", "second", "later", "flyer", "dm", "web", "tickets", "reception", "accounting", "merchandise", "other-dated", "null"]);
  });

  it("restores validated preferences and returns defaults for missing, malformed or retired values", () => {
    const custom = { query: " ＰＤＦ ", filter: "mine", section: "other", progress: "on-hold", sort: "section" };
    deepStrictEqual(parseTaskListPreferences(JSON.stringify(custom)), custom);
    strictEqual(hasTaskListPreferences(custom), true);
    strictEqual(hasTaskListPreferences(DEFAULT_TASK_LIST_PREFERENCES), false);
    for (const value of [null, "{", "null", "[]", "{}", JSON.stringify({ ...custom, sort: "retired" }),
      JSON.stringify({ ...custom, progress: "constructor" }), JSON.stringify({ ...custom, query: 7 })]) {
      deepStrictEqual(parseTaskListPreferences(value), DEFAULT_TASK_LIST_PREFERENCES);
    }
  });
});

describe("production task adapter", () => {
  it("generates independent distribution tasks for each enabled flyer and keeps the legacy common ID", () => {
    const flyers = [
      flyer("temporary", { name: "仮チラシ", distributionPlannedDate: "2026-11-28", distributionStartedDate: "2026-11-30" }),
      flyer("main", { name: "本チラシ", distributionPlannedDate: "2026-12-02", distributionChannels: { venue: true } }),
      flyer("recruitment", { name: "公募チラシ", distributionStartedDate: "2026-02-30", deliveryDate: "2026-11-01" }),
      flyer("unused", { name: "停止中", enabled: false }),
    ];
    const build = (data, records = flyers) => buildProductionTaskViews(project(data), [], records)
      .filter((task) => task.id.endsWith(":distribution"));
    const tasks = build({});
    deepStrictEqual(tasks.map(({ id, dueDate, status }) => [id, dueDate, status]), [
      ["standard:flyer:record:temporary:distribution", "2026-11-28", "complete"],
      ["standard:flyer:record:main:distribution", "2026-12-02", "not-started"],
      ["standard:flyer:record:recruitment:distribution", null, "not-started"],
    ]);
    strictEqual(getTaskDeadlineWarning(tasks[0], "2026-12-09"), "none");
    const reopened = build({}, [{ ...flyers[0], name: "改名", distributionStartedDate: undefined }])[0];
    strictEqual(reopened.id, tasks[0].id);
    strictEqual(getTaskDeadlineWarning(reopened, "2026-12-09"), "overdue");
    deepStrictEqual(filterAndSortTasks(tasks, "all", "flyer", "deadline-desc", null, "2026-12-09", { query: "配布開始", progress: "complete" }), [tasks[0]]);
    deepStrictEqual(build({ flyer: { flyer: { enabled: true, distributionStartedDate: "2026-12-01" },
      distribution: { started: true } } }, []).map(({ id, title, status }) => [id, title, status]), [
      ["standard:flyer:distribution", "配布開始（チラシ未指定）", "complete"],
      ["standard:flyer:flyer:distribution", "チラシ 配布開始", "complete"],
    ]);
    deepStrictEqual(build({ flyer: { distribution: { distributionStartDate: "2026-02-30", venue: true } } }, []), []);
  });
  it("completes logistics and distribution from their own flags, keeping their planned dates", () => {
    const today = "2026-12-09";
    const record = (done) => project({
      venue: { meeting: {
        loadIn: { dateTime: "2026-12-07T09:00", completed: done },
        loadOut: { dateTime: "2026-12-08T18:00", completed: done },
      } },
      flyer: { distribution: { venue: true, inserts: true, distributionStartDate: "2026-12-06", started: done } },
    });
    const selected = (source) => buildProductionTaskViews(source, []).filter(({ id }) =>
      ["standard:venue:meeting:load-in", "standard:venue:meeting:load-out", "standard:flyer:distribution"].includes(id));
    for (const done of [undefined, true, false]) {
      const tasks = selected(record(done));
      deepStrictEqual(tasks.map(({ dueDate }) => dueDate), ["2026-12-07", "2026-12-08", "2026-12-06"]);
      strictEqual(tasks.every((task) => task.status === (done ? "complete" : "not-started")), true);
      strictEqual(tasks.every((task) => getTaskDeadlineWarning(task, today) === (done ? "none" : "overdue")), true);
      strictEqual(filterAndSortTasks(tasks, "due-soon", "all", "section", null, today).length, done ? 0 : 3);
    }
    const moved = record(false);
    moved.production.venue.meeting.loadIn.dateTime = "2026-12-12T09:00";
    strictEqual(getTaskDeadlineWarning(selected(moved)[0], today), "within7Days");
  });
  it("generates existing standard work from every production section", () => {
    const tasks = buildProductionTaskViews(project(), []);
    deepStrictEqual([...new Set(tasks.filter((task) => task.source === "standard").map((task) => task.section))], [
      "venue", "flyer", "web", "tickets", "reception", "accounting", "merchandise",
    ]);
    strictEqual(tasks.some((task) => task.title === "チラシ提出済"), true);
    strictEqual(tasks.some((task) => task.title === "本公開"), true);
    strictEqual(tasks.some((task) => task.title === "受付への引継ぎ確認"), true);
  });

  it("excludes settings and reference values while retaining actionable work", () => {
    const tasks = buildProductionTaskViews(project({
      flyer: { specifications: { designer: "田中" }, flyer: { enabled: true } },
      web: { channels: { officialWebsite: true, x: true } },
      tickets: { methods: { reservationForm: true }, seating: { mode: "reserved" } },
      reception: { staff: [{ id: "staff-1", name: "佐藤", role: "受付" }] },
    }), []);
    const titles = tasks.map((task) => task.title);
    for (const setting of ["会場登録内容", "使用媒体", "販売方法", "座席方式", "デザイン担当", "受付スタッフ", "受付運用"]) {
      strictEqual(titles.includes(setting), false, `${setting} must not be a task`);
    }
    for (const action of ["チラシ提出済", "打ち合わせ", "チラシ 入稿", "本公開", "販売開始告知", "受付への引継ぎ確認", "受付名簿"]) {
      strictEqual(titles.includes(action), true, `${action} must remain a task`);
    }
  });

  it("uses all standard accounting tasks and includes each accounting custom task once", () => {
    const tasks = buildProductionTaskViews(project({ accounting: { tasks: [
      { id: "standard-cash-float", label: "上書き不可", phase: "before", custom: true, completed: true },
      { id: "custom-accounting", label: "独自精算", phase: "after", custom: true },
    ] } }), []);
    const accounting = tasks.filter((task) => task.section === "accounting");
    strictEqual(accounting.filter((task) => task.source === "standard").length, STANDARD_ACCOUNTING_TASKS.length);
    strictEqual(accounting.filter((task) => task.source === "accountingCustom").length, 1);
    strictEqual(accounting.filter((task) => task.title === "釣銭準備").length, 1);
    strictEqual(accounting.find((task) => task.title === "独自精算")?.id, "accounting-custom:custom-accounting");
  });

  it("merges tasks collection items without ID collisions", () => {
    const tasks = buildProductionTaskViews(project(), [{ id: "contract", title: "追加作業", stage: "", category_parent: "会場", category_child: "", done: false }]);
    const custom = tasks.find((task) => task.source === "customTask");
    strictEqual(custom?.id, "custom:contract");
    strictEqual(custom?.section, "venue");
    strictEqual(new Set(tasks.map((task) => task.id)).size, tasks.length);
  });

  it("classifies only explicit DM and insertion categories into the new section", () => {
    const tasks = buildProductionTaskViews(project(), [
      { id: "dm", title: "折込依頼", stage: "前期", category_parent: "制作", category_child: "DM・折込", done: false },
      { id: "postal", title: "郵送準備", stage: "中期", category_parent: "制作", category_child: "郵送", done: false },
      { id: "publicity", title: "従来広報", stage: "前期", category_parent: "制作", category_child: "広報", done: false },
    ]);
    deepStrictEqual(tasks.filter((task) => task.section === "dm").map(({ id }) => id), ["custom:dm", "custom:postal"]);
    strictEqual(tasks.find((task) => task.id === "custom:publicity")?.section, null);
    strictEqual(tasks.some((task) => task.source === "standard" && task.section === "dm"), false);
  });

  it("adds new production categories without removing the existing publicity category", () => {
    deepStrictEqual(mergeBuiltInTaskCategories({ 制作: ["広報", "受付", "会計"] }).制作, [
      "広報", "受付", "会計", "WEB／SNS", "DM・折込", "物販",
    ]);
  });

  it("classifies standard and custom merchandise work without changing stable IDs or edit targets", () => {
    const tasks = buildProductionTaskViews(project({
      venue: { meeting: { merchandiseApplication: "applied" } },
      reception: { merchandise: {
        enabled: true,
        productRegistration: true,
        inventoryRegistration: false,
        salesArea: false,
        pricePop: false,
        delivery: false,
        customItems: [{ id: "display", label: "陳列確認", checked: false }],
      } },
    }), [{
      id: "custom-merchandise", title: "追加商品を確認", stage: "中期",
      category_parent: "制作", category_child: "物販", done: false,
    }]);
    const merchandise = tasks.filter((task) => task.section === "merchandise");

    deepStrictEqual(merchandise.map((task) => task.id), [
      "standard:venue:meeting:merchandise",
      "standard:reception:merchandise:productRegistration",
      "standard:reception:merchandise:inventoryRegistration",
      "standard:reception:merchandise:salesArea",
      "standard:reception:merchandise:pricePop",
      "standard:reception:merchandise:delivery",
      "standard:reception:merchandise:custom:display",
      "custom:custom-merchandise",
    ]);
    strictEqual(merchandise[0]?.editTarget, "/projects/p1/production/venue");
    strictEqual(merchandise[1]?.editTarget, "/projects/p1/production/reception");
    strictEqual(merchandise.at(-1)?.editTarget, "/projects/p1/tasks");
    strictEqual(merchandise.every((task) => task.sectionLabel === "物販"), true);
  });

  it("maps all additional-task fields without affecting standard work", () => {
    const custom = toCustomProductionTask("p1", {
      id: "c1", title: "公演情報を集める", stage: "前期", category_parent: "Web", category_child: "調査",
      done: false, status: "in-progress", dueDate: "2026-11-20", priority: "high",
      assigneeUid: "u1", assigneeName: "田中", note: "候補をまとめる", source: "custom",
      relatedView: "external-performances",
    });
    strictEqual(custom.status, "in-progress");
    strictEqual(custom.dueDate, "2026-11-20");
    strictEqual(custom.priority, "high");
    strictEqual(custom.assigneeUid, "u1");
    strictEqual(custom.assignee, "田中");
    strictEqual(custom.note, "候補をまとめる");
    strictEqual(custom.relatedView, "external-performances");
    strictEqual(custom.relatedViewLabel, "折込管理");
    strictEqual(custom.relatedViewHref, "/projects/p1/external-performances");
    const invalid = toCustomProductionTask("p1", {
      id: "bad", title: "不正値", stage: "", category_parent: "", category_child: "", done: false,
      relatedView: "https://example.com",
    });
    strictEqual(invalid.relatedView, null);
    strictEqual(invalid.relatedViewHref, null);
  });

  it("uses filtered task totals for each section", () => {
    const tasks = buildProductionTaskViews(project({
      tickets: { methods: { reservationForm: true }, seating: { mode: "reserved" } },
    }), []);
    const counts = tasks.reduce((result, task) => {
      if (task.section) result[task.section] = (result[task.section] ?? 0) + 1;
      return result;
    }, {});
    strictEqual(counts.tickets, 1);
    strictEqual(tasks.filter((task) => task.section === "tickets")[0]?.title, "受付への引継ぎ確認");
  });

  it("uses only explicit dates, assignees, and completion values", () => {
    const tasks = buildProductionTaskViews(project({
      flyer: { specifications: { designer: "田中" }, flyer: { enabled: true, submissionPlannedDate: "2026-10-25" } },
      web: { page: { publishPlannedDate: "2026-10-26", published: true } },
    }), []);
    const submission = tasks.find((task) => task.id === "standard:flyer:flyer:submission");
    strictEqual(submission?.dueDate, "2026-10-25");
    strictEqual(submission?.assignee, "田中");
    strictEqual(submission?.status, "not-started");
    const page = tasks.find((task) => task.id === "standard:web:page");
    strictEqual(page?.status, "complete");
    strictEqual(getTaskDeadlineWarning(page, "2026-10-27"), "none");
  });

  it("keeps legacy flyer task IDs without duplicates and excludes a disabled legacy flyer", () => {
    const enabled = buildProductionTaskViews(project({ flyer: {
      flyer: { name: "既存チラシ", enabled: true, submissionDate: "2026-10-01" },
    } }), []);
    strictEqual(getFlyerRecordTaskId("legacy-production-flyer", "submission"), "standard:flyer:flyer:submission");
    deepStrictEqual(enabled.filter((task) => task.flyerRecordId === "legacy-production-flyer").map((task) => task.id), [
      "standard:flyer:flyer:submission",
      "standard:flyer:flyer:delivery",
      "standard:flyer:flyer:distribution",
    ]);
    strictEqual(enabled.filter((task) => task.id === "standard:flyer:flyer:submission").length, 1);
    strictEqual(enabled.find((task) => task.id === "standard:flyer:flyer:submission")?.title, "既存チラシ 入稿");
    strictEqual(enabled.find((task) => task.id === "standard:flyer:flyer:submission")?.status, "complete");

    const disabled = buildProductionTaskViews(project({ flyer: { flyer: { enabled: false } } }), []);
    strictEqual(disabled.some((task) => task.flyerRecordId === "legacy-production-flyer"), false);
  });

  it("derives stable standard tasks from each enabled flyer and ignores disabled or deleted records", () => {
    const records = [
      flyer("recruit", { name: "公募用チラシ", submissionPlannedDate: "2026-10-10", submissionDate: "2026-10-09" }),
      flyer("main", { name: "本番チラシ", deliveryPlannedDate: "2027-01-20", deliveryDate: "2027-01-19" }),
      flyer("unused", { name: "使用しないチラシ", enabled: false, submissionPlannedDate: "2026-09-01" }),
    ];
    const tasks = buildProductionTaskViews(project({ flyer: { flyer: { enabled: false } } }), [], records);
    const recordTasks = tasks.filter((task) => task.flyerRecordId && task.flyerRecordId !== "legacy-production-flyer");
    strictEqual(recordTasks.length, 6);
    strictEqual(new Set(recordTasks.map((task) => task.id)).size, 6);
    strictEqual(recordTasks.every((task) => task.source === "standard" && task.section === "flyer"), true);
    strictEqual(recordTasks.every((task) => task.editTarget === "/projects/p1/production/flyer"), true);
    strictEqual(tasks.some((task) => task.id.includes("unused")), false);
    deepStrictEqual(recordTasks.map(({ id }) => id), [
      "standard:flyer:record:recruit:submission",
      "standard:flyer:record:recruit:delivery",
      "standard:flyer:record:recruit:distribution",
      "standard:flyer:record:main:submission",
      "standard:flyer:record:main:delivery",
      "standard:flyer:record:main:distribution",
    ]);
    const recruitSubmission = tasks.find((task) => task.id === "standard:flyer:record:recruit:submission");
    strictEqual(recruitSubmission?.title, "公募用チラシ 入稿");
    strictEqual(recruitSubmission?.status, "complete");
    strictEqual(recruitSubmission?.dueDate, "2026-10-10");
    strictEqual(tasks.find((task) => task.id === "standard:flyer:record:recruit:delivery")?.status, "not-started");
    strictEqual(tasks.find((task) => task.id === "standard:flyer:record:main:delivery")?.status, "complete");

    const afterDelete = buildProductionTaskViews(project({ flyer: { flyer: { enabled: false } } }), [], records.slice(1));
    strictEqual(afterDelete.some((task) => task.id.includes("recruit")), false);
  });

  it("keeps common, poster, and custom work alongside legacy and new flyer tasks", () => {
    const tasks = buildProductionTaskViews(project({ flyer: {
      flyer: { enabled: true },
      poster: { enabled: true, submissionDate: "2026-10-02" },
      information: { informationFinalized: true },
    } }), [{ id: "extra", title: "配布先確認", stage: "", category_parent: "制作", category_child: "チラシ", done: false }], [
      flyer("main", { name: "本番チラシ" }),
      flyer("second", { name: "別チラシ" }),
    ]);
    strictEqual(tasks.filter((task) => task.groupType === "flyer").length, 9);
    strictEqual(tasks.filter((task) => task.groupType === "common").length, 4);
    strictEqual(tasks.filter((task) => task.groupType === "poster").length, 2);
    strictEqual(tasks.find((task) => task.id === "standard:flyer:poster:submission")?.status, "complete");
    strictEqual(tasks.find((task) => task.id === "standard:flyer:information:informationFinalized")?.status, "complete");
    strictEqual(tasks.find((task) => task.id === "custom:extra")?.source, "customTask");
    strictEqual(new Set(tasks.map((task) => task.id)).size, tasks.length);
  });

  it("reuses deadline sorting and overdue warnings for generated flyer tasks", () => {
    const tasks = buildProductionTaskViews(project({ flyer: { flyer: { enabled: false } } }), [], [
      flyer("no-date", { name: "予定日なし" }),
      flyer("late", { name: "期限超過", submissionPlannedDate: "2026-10-01" }),
    ]).filter((task) => task.groupType === "flyer");
    strictEqual(sortTasksByDeadline(tasks)[0]?.id, "standard:flyer:record:late:submission");
    strictEqual(getTaskDeadlineWarning(tasks.find((task) => task.id === "standard:flyer:record:late:submission"), "2026-10-02"), "overdue");
    strictEqual(tasks.filter((task) => task.flyerRecordId === "no-date").length, 3);
  });

  it("treats the reported delivered-only flyer as submitted without changing its deadline", () => {
    const record = flyer("draft", { name: "仮チラシ", submissionPlannedDate: "2026-11-16", deliveryPlannedDate: "2026-11-22", deliveryDate: "2026-11-25" });
    const getTasks = (item) => buildProductionTaskViews(project(), [], [item]).filter(({ flyerRecordId }) => flyerRecordId === item.id);
    const [submission, delivery] = getTasks(record);
    deepStrictEqual([submission.status, submission.dueDate, delivery.status, delivery.dueDate], ["complete", "2026-11-16", "complete", "2026-11-22"]);
    strictEqual(getTaskDeadlineWarning(submission, "2026-12-08"), "none");
    const reopened = getTasks({ ...record, deliveryDate: undefined, submissionPlannedDate: "2026-11-19" })[0];
    strictEqual(reopened.id, submission.id);
    strictEqual(reopened.dueDate, "2026-11-19");
    strictEqual(getTaskDeadlineWarning(reopened, "2026-12-08"), "overdue");
    const explicit = getTasks({ ...record, submissionDate: "2026-11-18", deliveryDate: undefined })[0];
    strictEqual(explicit.status, "complete");
    deepStrictEqual(filterAndSortTasks([reopened], "due-soon", "flyer", "section", null, "2026-12-08", { query: "仮チラシ", progress: "not-started" }), [reopened]);
    deepStrictEqual(filterAndSortTasks([submission, delivery], "due-soon", "flyer", "section", null, "2026-12-08"), []);
  });

  it("uses delivered-only legacy data for both enabled print items and rejects impossible dates", () => {
    const tasks = buildProductionTaskViews(project({ flyer: {
      specifications: { flyerEnabled: true, posterEnabled: true },
      progress: { submissionPlannedDate: "2026-02-30" },
      print: { deliveryDate: "2026-03-02" },
    } }), [], [flyer("invalid", { deliveryDate: "2026-02-30" })]);
    for (const id of ["standard:flyer:flyer:submission", "standard:flyer:poster:submission"]) {
      const task = tasks.find((item) => item.id === id);
      strictEqual(task?.status, "complete");
      strictEqual(task?.dueDate, null);
    }
    strictEqual(tasks.find((item) => item.id === "standard:flyer:record:invalid:submission")?.status, "not-started");
    strictEqual(tasks.find((item) => item.id === "standard:flyer:record:invalid:delivery")?.status, "not-started");
  });

  it("projects the reception checklist only for current shows and applicable operations", () => {
    const source = project({ reception: { operation: { cash: true }, closingByPerformance: [
      { performanceId: "show-1", registerClosed: true, inventoryChecked: true, customItems: [{ id: "custom", label: "鍵を返す", checked: true }] },
      { performanceId: "removed", salesChecked: true },
    ] } });
    source.data.performances.push({ id: "new", date: "2026-11-16", startTime: "18:00" });
    const checklist = (record) => buildProductionTaskViews(record, []).filter(({ id }) => id.includes(":closing:"));
    const tasks = checklist(source);
    deepStrictEqual(tasks.map(({ id, status }) => [id, status]), [
      ["standard:reception:closing:show-1:salesChecked", "not-started"],
      ["standard:reception:closing:show-1:cashChecked", "not-started"],
      ["standard:reception:closing:show-1:custom:custom", "complete"],
      ["standard:reception:closing:new:salesChecked", "not-started"],
      ["standard:reception:closing:new:cashChecked", "not-started"],
    ]);
    source.data.performances[0].date = "2026-11-19";
    const updated = checklist(source)[0];
    strictEqual(updated.id, tasks[0].id);
    strictEqual(updated.detailLabel, "2026-11-19 13:00");
    strictEqual(updated.dueDate, null);
  });

  it("keeps standard work read-only here and permits custom completion only to editors", () => {
    const standard = viewTask("standard");
    const custom = toCustomProductionTask("p1", { id: "c1", title: "追加", stage: "", category_parent: "会場", category_child: "", done: false });
    strictEqual(canToggleProductionTask(standard, true), false);
    strictEqual(canToggleProductionTask(custom, true), true);
    strictEqual(canToggleProductionTask(custom, false), false);
  });
});

describe("task view helpers", () => {
  it("normalizes task creation values and rejects an empty title", () => {
    deepStrictEqual(buildTaskCreateInput({
      title: "  入稿  ", stage: " 前期 ", category_parent: " 広報 ", category_child: " チラシ ",
      dueDate: "2026-11-20", status: "in-progress", priority: "high", assigneeUid: " u1 ", assigneeName: " 田中 ", note: " 確認 ",
      relatedView: "production-flyer",
    }), {
      title: "入稿", stage: "前期", category_parent: "広報", category_child: "チラシ", dueDate: "2026-11-20",
      status: "in-progress", priority: "high", assigneeUid: "u1", assigneeName: "田中", note: "確認", relatedView: "production-flyer",
    });
    strictEqual(buildTaskCreateInput({
      title: "不正", stage: "", category_parent: "", category_child: "", dueDate: "", status: "not-started",
      priority: "normal", assigneeUid: "", assigneeName: "", note: "", relatedView: "https://example.com",
    }), null);
    strictEqual(buildTaskCreateInput({ ...{ title: "  ", stage: "", category_parent: "", category_child: "" }, dueDate: "", status: "not-started", priority: "normal", assigneeUid: "", assigneeName: "", note: "" }), null);
  });

  it("keeps progress status separate from explicit deadline warnings", () => {
    strictEqual(getTaskProgressStatus(viewTask("progress", { status: "in-progress" })), "in-progress");
    strictEqual(getTaskDeadlineWarning(viewTask("14", { dueDate: "2026-11-03" }), "2026-10-20"), "within14Days");
    strictEqual(getTaskDeadlineWarning(viewTask("7", { dueDate: "2026-10-27" }), "2026-10-20"), "within7Days");
    strictEqual(getTaskDeadlineWarning(viewTask("late", { dueDate: "2026-10-19" }), "2026-10-20"), "overdue");
    strictEqual(getTaskDeadlineWarning(viewTask("done", { dueDate: "2026-10-01", status: "complete" }), "2026-10-20"), "none");
    strictEqual(getTaskDeadlineWarning(viewTask("no-date"), "2026-10-20"), "none");
  });

  it("aggregates the strongest warning across standard and custom tasks", () => {
    strictEqual(aggregateTaskWarning([
      viewTask("normal", { dueDate: "2026-12-01" }),
      viewTask("soon", { dueDate: "2026-10-26", source: "customTask", customTaskId: "soon" }),
      viewTask("late", { dueDate: "2026-10-19" }),
    ], "2026-10-20"), "overdue");
  });

  it("sorts dated tasks first and preserves source order for equal or missing deadlines", () => {
    deepStrictEqual(sortTasksByDeadline([
      viewTask("none-a"), viewTask("later", { dueDate: "2026-11-02" }),
      viewTask("first", { dueDate: "2026-10-25" }), viewTask("none-b"),
    ]).map(({ id }) => id), ["first", "later", "none-a", "none-b"]);
  });

  it("sorts deadlines in both directions while always keeping undated tasks last", () => {
    const tasks = [
      viewTask("same-a", { dueDate: "2026-11-02" }), viewTask("none-a"),
      viewTask("first", { dueDate: "2026-10-25" }), viewTask("same-b", { dueDate: "2026-11-02" }),
      viewTask("none-b"),
    ];
    deepStrictEqual(sortTasks(tasks, "deadline-asc").map(({ id }) => id), ["first", "same-a", "same-b", "none-a", "none-b"]);
    deepStrictEqual(sortTasks(tasks, "deadline-desc").map(({ id }) => id), ["same-a", "same-b", "first", "none-a", "none-b"]);
  });

  it("sorts progress by active, not started, on hold and complete with deadline and stable ties", () => {
    deepStrictEqual(sortTasks([
      viewTask("complete", { status: "complete", dueDate: "2026-10-01" }),
      viewTask("todo-later", { dueDate: "2026-11-02" }),
      viewTask("active-later", { status: "in-progress", dueDate: "2026-11-03" }),
      viewTask("hold", { status: "on-hold" }),
      viewTask("active-first", { status: "in-progress", dueDate: "2026-10-20" }),
      viewTask("todo-first", { dueDate: "2026-11-01" }),
      viewTask("unknown", { status: "future-status" }),
    ], "progress").map(({ id }) => id), [
      "active-first", "active-later", "todo-first", "todo-later", "hold", "complete", "unknown",
    ]);
  });

  it("filters incomplete, approaching, and only explicitly assigned current-user tasks", () => {
    const tasks = [
      viewTask("mine", { dueDate: "2026-10-25", assigneeUid: "u1" }),
      viewTask("unknown", { dueDate: "2026-12-01" }),
      viewTask("done", { dueDate: "2026-10-01", status: "complete", assignee: "田中" }),
    ];
    deepStrictEqual(filterTasks(tasks, "mine", { uid: "u1", displayName: "田中" }, "2026-10-20").map(({ id }) => id), ["done", "mine"]);
    deepStrictEqual(filterTasks(tasks, "incomplete", null, "2026-10-20").map(({ id }) => id), ["mine", "unknown"]);
    deepStrictEqual(filterTasks(tasks, "due-soon", null, "2026-10-20").map(({ id }) => id), ["mine"]);
  });

  it("combines the existing target filter with resolved sections including other", () => {
    const tasks = [
      viewTask("venue-mine", { section: "venue", sectionLabel: "会場", assigneeUid: "u1", dueDate: "2026-11-02" }),
      viewTask("venue-other", { section: "venue", sectionLabel: "会場", assigneeUid: "u2", dueDate: "2026-10-25" }),
      viewTask("web-mine", { assigneeUid: "u1", dueDate: "2026-10-24" }),
      viewTask("other", { section: null, sectionLabel: "その他", dueDate: "2026-10-23" }),
      viewTask("other-done", { section: null, sectionLabel: "その他", status: "complete", dueDate: "2026-10-22" }),
    ];
    deepStrictEqual(filterAndSortTasks(tasks, "mine", "venue", "deadline-asc", { uid: "u1" }, "2026-10-20").map(({ id }) => id), ["venue-mine"]);
    deepStrictEqual(filterAndSortTasks(tasks, "incomplete", "other", "deadline-asc", null, "2026-10-20").map(({ id }) => id), ["other"]);
    deepStrictEqual(filterAndSortTasks(tasks, "all", "all", "deadline-asc", null, "2026-10-20").map(({ id }) => id), [
      "other-done", "other", "web-mine", "venue-other", "venue-mine",
    ]);
  });

  it("filters merchandise tasks from the resolved production section", () => {
    const tasks = [
      viewTask("merchandise", { section: "merchandise", sectionLabel: "物販" }),
      viewTask("reception", { section: "reception", sectionLabel: "当日受付" }),
    ];
    deepStrictEqual(filterAndSortTasks(tasks, "all", "merchandise", "deadline-asc", null, "2026-10-20").map(({ id }) => id), [
      "merchandise",
    ]);
  });

  it("returns the section already resolved by the adapter", () => {
    strictEqual(getTaskSection(viewTask("flyer", { section: "flyer" })), "flyer");
    strictEqual(getTaskSection(viewTask("unknown", { section: null })), null);
  });

  it("uses a quiet dash for tasks without deadlines", () => {
    strictEqual(formatTaskDueDate(null), "—");
    strictEqual(formatTaskDueDate("2026-10-25"), "10/25");
  });
});

describe("additional task UI", () => {
  it("places DM and insertion between flyer and WEB/SNS with the existing management link", async () => {
    const page = await readFile(new URL("../app/projects/[projectId]/page.tsx", import.meta.url), "utf8");
    const flyer = page.indexOf('slug: "flyer", label: "チラシ・ポスター"');
    const dm = page.indexOf('slug: "dm", label: "DM・折込"');
    const web = page.indexOf('slug: "web", label: "WEB／SNS"');
    strictEqual(flyer >= 0 && flyer < dm && dm < web, true);
    strictEqual(page.includes('href={`/projects/${projectId}/external-performances`}>折込管理</Link>'), true);
  });

  it("places merchandise after accounting as the eighth roadmap section", async () => {
    const page = await readFile(new URL("../app/projects/[projectId]/page.tsx", import.meta.url), "utf8");
    const accounting = page.indexOf('slug: "accounting", label: "会計"');
    const merchandise = page.indexOf('slug: "merchandise", label: "物販"');
    strictEqual(accounting >= 0 && accounting < merchandise, true);
    strictEqual((page.match(/kind: "range", slug:/g) ?? []).length, 8);
  });

  it("offers create, edit, delete, assignment and mobile-friendly shared task controls", async () => {
    const page = await readFile(new URL("../app/projects/[projectId]/tasks/page.tsx", import.meta.url), "utf8");
    const drawer = await readFile(new URL("../app/projects/[projectId]/TaskDetailDrawer.tsx", import.meta.url), "utf8");
    strictEqual(page.includes("＋ タスクを追加"), true);
    strictEqual(page.includes("追加タスクを編集"), true);
    strictEqual(page.includes("getProjectMembers"), true);
    strictEqual(page.includes("updateTask(projectId"), true);
    strictEqual(page.includes("deleteTask(projectId"), true);
    strictEqual(page.includes("window.confirm"), true);
    strictEqual(page.includes("if (!window.confirm"), true);
    strictEqual(page.includes("placeholder=\"例：制作\""), true);
    strictEqual(page.includes("関連画面"), true);
    strictEqual(page.includes("TASK_RELATED_VIEW_DEFINITIONS.map"), true);
    strictEqual(drawer.includes("このタスクを削除"), true);
    strictEqual(drawer.includes("task.source !== \"customTask\""), true);
    strictEqual(drawer.includes("task.relatedViewHref"), true);
    strictEqual(drawer.includes("task.relatedViewLabel"), true);
  });

  it("uses shared section and sort controls for the desktop table and mobile cards", async () => {
    const [page, styles] = await Promise.all([
      readFile(new URL("../app/projects/[projectId]/tasks/page.tsx", import.meta.url), "utf8"),
      readFile(new URL("../app/projects/[projectId]/tasks/tasks.module.css", import.meta.url), "utf8"),
    ]);
    strictEqual(page.includes("filterAndSortTasks(tasks, preferences.filter, preferences.section, preferences.sort"), true);
    strictEqual(page.match(/filtered\.map\(/g)?.length, 2);
    strictEqual(page.includes('aria-controls="task-list-details"'), true);
    strictEqual(page.includes('aria-expanded={detailsOpen}'), true);
    strictEqual(page.includes("TASK_SECTION_FILTER_OPTIONS.map"), true);
    strictEqual(page.includes("TASK_PROGRESS_FILTER_OPTIONS.map"), true);
    strictEqual(page.includes("TASK_SORT_OPTIONS.map"), true);
    strictEqual(page.includes("／ 全 ${tasks.length} 件"), true);
    strictEqual(styles.includes('.selectControls[data-expanded="false"]'), true);
  });

  it("loads the same flyer records on the project roadmap and task list and groups roadmap rows", async () => {
    const [roadmap, taskList, styles, flyerLoader] = await Promise.all([
      readFile(new URL("../app/projects/[projectId]/page.tsx", import.meta.url), "utf8"),
      readFile(new URL("../app/projects/[projectId]/tasks/page.tsx", import.meta.url), "utf8"),
      readFile(new URL("../app/projects/[projectId]/project-roadmap.module.css", import.meta.url), "utf8"),
      readFile(new URL("../app/projects/[projectId]/ProductionTaskFlyers.tsx", import.meta.url), "utf8"),
    ]);
    for (const source of [roadmap, taskList]) {
      strictEqual(source.includes("useProductionTaskFlyers(projectId, actor.uid)"), true);
      strictEqual(source.includes("<ProductionTaskFlyerStatus {...flyerLoad}"), true);
      strictEqual(source.includes("buildProductionTaskViews(project,"), true);
      strictEqual(source.includes("task.flyerRecordId"), true);
    }
    strictEqual(flyerLoader.includes('getProjectFlyers(projectId, undefined, "server")'), true);
    strictEqual(roadmap.includes("groupFlyerRoadmapTasks"), true);
    strictEqual(roadmap.includes("個別チラシ"), true);
    strictEqual(styles.includes(".flyerTaskGroups"), true);
  });
});
