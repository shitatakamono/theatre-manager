import { deepStrictEqual, strictEqual, throws } from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildManagedPersonValues,
  EMPTY_MANAGED_PERSON_INPUT,
  PEOPLE_MANAGEMENT_SORT_OPTIONS,
  filterManagedPeople,
  getManagedPersonChangedFields,
  getPersonAssociations,
  normalizePeopleManagementListSort,
  sortManagedPeople,
} from "../lib/people-management.ts";
import { countNotificationRecipients, sortNotificationRecipients } from "../lib/notification-recipients.ts";

it("orders the same notification rows in all four modes without changing counts", () => {
  const sample = [
    ["おおた", "cast", "linked", 0],
    ["うえだ", "staff", "not_linked", 2],
    ["あらい", "other", "not_linked", 3],
    ["いのうえ", "cast", "not_linked", 1],
    ["かとう", "cast", "unknown", 4],
    ["えんどう", "account", "linked", null],
  ];
  const rows = sample.map(([name, group, line, peopleOrder]) => ({
    name, group, line, peopleOrder, notifications: { rehearsalReminder: { target: group !== "account", status: line === "linked" && group !== "account" ? "ready" : line === "unknown" ? "unknown" : "blocked" } },
  }));
  const orders = {
    cast: ["いのうえ", "おおた", "かとう", "うえだ", "あらい", "えんどう"],
    name: ["あらい", "いのうえ", "うえだ", "えんどう", "おおた", "かとう"],
    unlinked: ["いのうえ", "うえだ", "あらい", "かとう", "おおた", "えんどう"],
    people: ["おおた", "いのうえ", "うえだ", "あらい", "かとう", "えんどう"],
  };
  for (const [sort, expected] of Object.entries(orders)) {
    const sorted = sortNotificationRecipients(rows, sort);
    deepStrictEqual(sorted.map(({ name }) => name), expected);
    deepStrictEqual(new Set(sorted), new Set(rows));
    deepStrictEqual(countNotificationRecipients({ rows: sorted }, "rehearsalReminder"),
      { target: 5, unknownTarget: 0, ready: 1, unknown: 1 });
  }
  deepStrictEqual(rows.map(({ name }) => name), sample.map(([name]) => name));
});

const input = {
  displayName: " 田中 裕介 ",
  attendanceTarget: false,
  specialPractice: "none",
  linkedUserUid: null,
  publicNote: " 備考 ",
};

describe("people management values", () => {
  it("exposes only role-priority options and falls back old name values to cast priority", () => {
    deepStrictEqual(PEOPLE_MANAGEMENT_SORT_OPTIONS, [
      { value: "cast_first", label: "キャスト優先" },
      { value: "staff_first", label: "スタッフ優先" },
    ]);
    strictEqual(normalizePeopleManagementListSort("staff_first"), "staff_first");
    strictEqual(normalizePeopleManagementListSort("cast_first"), "cast_first");
    strictEqual(normalizePeopleManagementListSort("name"), "cast_first");
    strictEqual(normalizePeopleManagementListSort(""), "cast_first");
  });

  it("creates an active person while keeping attendance opt-in", () => {
    deepStrictEqual(buildManagedPersonValues(input), {
      displayName: "田中 裕介",
      attendanceTarget: false,
      specialPractice: "none",
      rehearsalParticipationTypes: ["acting"],
      linkedUserUid: null,
      publicNote: "備考",
      active: true,
    });
    strictEqual(buildManagedPersonValues({ ...input, attendanceTarget: true }).attendanceTarget, true);
    throws(() => buildManagedPersonValues({ ...input, displayName: " " }), /氏名/);
  });

  it("keeps a directly added other person without rehearsal participation by default", () => {
    deepStrictEqual(buildManagedPersonValues({
      ...EMPTY_MANAGED_PERSON_INPUT,
      displayName: "その他の関係者",
    }).rehearsalParticipationTypes, []);
  });

  it("reports only editable people fields", () => {
    const before = buildManagedPersonValues(input);
    const after = buildManagedPersonValues({
      ...input,
      attendanceTarget: true,
      linkedUserUid: "member-a",
    });
    deepStrictEqual(getManagedPersonChangedFields(before, after), ["出欠管理対象", "システム利用者連携"]);
    const rehearsalsChanged = buildManagedPersonValues({
      ...input,
      rehearsalParticipationTypes: ["acting", "stage_combat"],
    });
    deepStrictEqual(getManagedPersonChangedFields(before, rehearsalsChanged), ["参加する稽古"]);
  });

  it("shows active people by default and can include ended people", () => {
    const people = [
      { id: "active", active: true },
      { id: "inactive", active: false },
    ];
    deepStrictEqual(filterManagedPeople(people, false).map(({ id }) => id), ["active"]);
    deepStrictEqual(filterManagedPeople(people, true).map(({ id }) => id), ["active", "inactive"]);
  });

  it("derives cast and staff registration from personId without copying it to people", () => {
    deepStrictEqual(getPersonAssociations(
      "person-a",
      "本名",
      [
        { id: "cast-a", order: 1, name: "管理名", displayName: "芸名", personId: "person-a" },
        { id: "cast-b", order: 2, name: "管理名", displayName: "", personId: "person-a" },
      ],
      [{ id: "role-a", role: "演出", members: [{ id: "staff-a", name: "氏名", personId: "person-a" }] }]
    ), {
      cast: true,
      staff: true,
      castLabels: ["芸名"],
      staffRoles: ["演出"],
    });
    deepStrictEqual(getPersonAssociations(
      "person-a",
      "本名",
      [{ id: "cast-a", order: 1, name: "旧氏名", displayName: "", personId: "person-a" }],
      []
    ).castLabels, ["本名"]);
    deepStrictEqual(getPersonAssociations("person-b", "別の本名", [], []), {
      cast: false,
      staff: false,
      castLabels: [],
      staffRoles: [],
    });
  });

  it("uses performance listing order for the prioritized role and names for remaining groups", () => {
    const managedPeople = [
      { id: "other-a", displayName: "あおい", active: true },
      { id: "staff-ka", displayName: "かとう", active: true },
      { id: "cast-sa", displayName: "さとう", active: true },
      { id: "both-i", displayName: "いとう", active: true },
      { id: "cast-a", displayName: "あべ", active: false },
      { id: "staff-a", displayName: "あらい", active: true },
    ];
    const cast = [
      { id: "cast-1", order: 1, name: "さとう", personId: "cast-sa" },
      { id: "cast-2", order: 2, name: "いとう", personId: "both-i" },
      { id: "cast-3", order: 3, name: "あべ", personId: "cast-a" },
    ];
    const staff = [{ id: "role-1", role: "演出", members: [
      { id: "staff-1", name: "かとう", personId: "staff-ka" },
      { id: "staff-2", name: "いとう", personId: "both-i" },
      { id: "staff-3", name: "あらい", personId: "staff-a" },
    ] }];

    deepStrictEqual(
      sortManagedPeople(filterManagedPeople(managedPeople, true), cast, staff, "cast_first").map(({ id }) => id),
      ["cast-sa", "both-i", "cast-a", "staff-ka", "staff-a", "other-a"]
    );
    deepStrictEqual(
      sortManagedPeople(filterManagedPeople(managedPeople, true), cast, staff, "staff_first").map(({ id }) => id),
      ["staff-ka", "both-i", "staff-a", "cast-sa", "cast-a", "other-a"]
    );
    deepStrictEqual(
      sortManagedPeople(filterManagedPeople(managedPeople, true), cast, staff, "name").map(({ id }) => id),
      ["other-a", "cast-a", "staff-a", "both-i", "staff-ka", "cast-sa"]
    );
    deepStrictEqual(
      sortManagedPeople(filterManagedPeople(managedPeople, false), cast, staff, "cast_first").map(({ id }) => id),
      ["cast-sa", "both-i", "staff-ka", "staff-a", "other-a"]
    );
  });

  it("reuses cast order and explicit per-role staff order for published ordering", () => {
    const managedPeople = [
      { id: "other", displayName: "その他", active: true },
      { id: "cast-2", displayName: "キャスト二", active: true },
      { id: "staff-1", displayName: "スタッフ一", active: true },
      { id: "both", displayName: "兼任", active: true },
      { id: "multi", displayName: "複数役職", active: true },
      { id: "cast-1", displayName: "キャスト一", active: true },
      { id: "staff-2", displayName: "スタッフ二", active: true },
    ];
    const cast = [
      { id: "cast-b", order: 20, name: "キャスト二", personId: "cast-2" },
      { id: "cast-both", order: 10, name: "兼任", personId: "both" },
      { id: "cast-a", order: 5, name: "キャスト一", personId: "cast-1" },
    ];
    const staff = [
      { id: "role-1", role: "演出", order: 20, members: [
        { id: "staff-b", order: 3, name: "スタッフ二", personId: "staff-2" },
        { id: "staff-both", order: 1, name: "兼任", personId: "both" },
        { id: "staff-multi-1", order: 2, name: "複数役職", personId: "multi" },
      ] },
      { id: "role-2", role: "舞台監督", order: 10, members: [
        { id: "staff-a", name: "スタッフ一", personId: "staff-1" },
        { id: "staff-multi-2", name: "複数役職", personId: "multi" },
      ] },
    ];

    deepStrictEqual(sortManagedPeople(managedPeople, cast, staff, "cast_order").map(({ id }) => id), [
      "cast-1", "both", "cast-2", "staff-1", "multi", "staff-2", "other",
    ]);
    deepStrictEqual(sortManagedPeople(managedPeople, cast, staff, "staff_order").map(({ id }) => id), [
      "staff-1", "multi", "both", "staff-2", "cast-1", "cast-2", "other",
    ]);
    deepStrictEqual(sortManagedPeople(managedPeople, cast, staff, "cast_first").map(({ id }) => id), [
      "cast-1", "both", "cast-2", "staff-1", "multi", "staff-2", "other",
    ]);
    deepStrictEqual(sortManagedPeople(managedPeople, cast, staff, "staff_first").map(({ id }) => id), [
      "staff-1", "multi", "both", "staff-2", "cast-1", "cast-2", "other",
    ]);
  });

  it("keeps name ordering independent from cast and staff listing order", () => {
    const managedPeople = [
      { id: "other", displayName: "あおい", active: true },
      { id: "both", displayName: "いとう", active: true },
      { id: "cast", displayName: "さとう", active: true },
      { id: "staff", displayName: "かとう", active: true },
    ];
    const cast = [
      { id: "cast-1", order: 1, name: "さとう", personId: "cast" },
      { id: "cast-2", order: 2, name: "いとう", personId: "both" },
    ];
    const staff = [{ id: "role-1", role: "演出", members: [
      { id: "staff-1", name: "かとう", personId: "staff" },
      { id: "staff-2", name: "いとう", personId: "both" },
    ] }];

    deepStrictEqual(sortManagedPeople(managedPeople, cast, staff, "name").map(({ id }) => id), [
      "other", "both", "staff", "cast",
    ]);
    deepStrictEqual(sortManagedPeople(managedPeople, cast, staff, "cast_first").map(({ id }) => id), [
      "cast", "both", "staff", "other",
    ]);
    deepStrictEqual(sortManagedPeople(managedPeople, cast, staff, "staff_first").map(({ id }) => id), [
      "staff", "both", "cast", "other",
    ]);
  });
});
