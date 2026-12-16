import type { ChangeEvent, ChangeKind, ChangeValues, RehearsalContext } from "./project-line-change-events.ts";

export type SummaryRow = {
  category: string | null;
  group: string;
  heading: string;
  change: string;
};

const dateFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", weekday: "short",
});
const timeFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

const insertionLabels: Record<string, string> = {
  organization: "団体名", title: "公演名", venue: "会場・持込先", method: "方法", date: "折込・受渡日時",
  workers: "作業者", insertionDate: "折込日", quantity: "部数", address: "郵送先住所", recipient: "宛名", arrivalText: "補足", arrivalDate: "必着日",
  arrivalWindow: "到着時間帯", transitDays: "配送所要日数", bufferDays: "余裕日数",
  deadline: "最終発送期限", shippedDate: "発送日", status: "対応状況", note: "折込メモ",
};
const privateFields = new Set(["address", "recipient", "note"]);
function insertionRow(id: string, before: ChangeValues | null, after: ChangeValues | null): SummaryRow | null {
  const values = after ?? before;
  if (!values) return null;
  const name = [values.organization, values.title].filter(Boolean).join(" / ") || "名称未設定";
  const label = !before ? "新規登録" : !after ? "削除" : "情報変更";
  const fields = Object.entries(insertionLabels).flatMap(([key, title]) => {
    if (!before || !after) return !privateFields.has(key) && key !== "organization" && key !== "title" && values[key]
      ? [`${title}：${values[key]}`] : [];
    // Recorded events from before the worker field was introduced have no worker value.
    const oldValue = key === "workers" ? before[key] ?? "" : before[key];
    const newValue = key === "workers" ? after[key] ?? "" : after[key];
    if (oldValue === undefined || newValue === undefined || oldValue === newValue) return [];
    const empty = key === "arrivalWindow" ? "時間指定なし" : "未設定";
    return [privateFields.has(key) ? `${title} が変更されました` : `${title}：${oldValue || empty} → ${newValue || empty}`];
  });
  if (before && after && !fields.length) return null;
  return { category: null, group: id, heading: `■ ${label}　${name}`, change: fields.join("\n") };
}

function attendanceLabel(value: ChangeValues | null, rehearsal: RehearsalContext) {
  if (!value) return "未回答";
  if (value.status === "absent") return "不参加";
  if (value.status === "tentative") return "未定";
  if (value.status !== "attending") return "未回答";
  const from = value.from;
  const until = value.until;
  if (!from || !until) return "参加";
  const start = timeFormat.format(rehearsal.start);
  const end = rehearsal.end === null ? null : timeFormat.format(rehearsal.end);
  if (end === null || end <= start || until <= start || from >= end) return `参加（参加可能 ${from}〜${until}）`;
  const details = [
    from > start ? `遅刻 ${from}から` : "",
    until < end ? `早退 ${until}まで` : "",
  ].filter(Boolean);
  return details.length ? `参加（${details.join("・")}）` : "参加";
}

export function summarizeProjectLineChanges(events: ChangeEvent[]): SummaryRow[] {
  // Missing context makes the final state unsafe for every change to that
  // attendance record in this window, including otherwise valid earlier events.
  const unresolved = new Set(events.filter(({ kind, contextUnavailable }) => kind === "attendance" && contextUnavailable)
    .map(({ targetId }) => targetId));
  const sorted = [...events].sort((a, b) => a.occurredAt.seconds - b.occurredAt.seconds
    || a.occurredAt.nanoseconds - b.occurredAt.nanoseconds || a.eventId.localeCompare(b.eventId));
  const net = new Map<string, {
    event: ChangeEvent; before: ChangeValues | null; after: ChangeValues | null;
    rehearsal?: RehearsalContext; category?: RehearsalContext["categories"][number];
  }>();
  for (const event of sorted) {
    if (event.kind === "insertion") {
      const key = JSON.stringify([event.kind, event.targetId]);
      const first = net.get(key);
      net.set(key, { event, before: first ? first.before : event.before, after: event.after });
    } else {
      if (unresolved.has(event.targetId)) continue;
      for (const rehearsal of event.rehearsals) for (const category of rehearsal.categories) {
        const key = JSON.stringify([event.kind, event.targetId, rehearsal.id, category.id]);
        const first = net.get(key);
        net.set(key, { event, before: first ? first.before : event.before, after: event.after, rehearsal, category });
      }
    }
  }
  return [...net.values()].flatMap(({ event, before, after, rehearsal, category }) => {
    if (JSON.stringify(before) === JSON.stringify(after)) return [];
    if (!rehearsal || !category) {
      const row = insertionRow(event.targetId, before, after);
      return row ? [row] : [];
    }
    const a = attendanceLabel(before, rehearsal);
    const b = attendanceLabel(after, rehearsal);
    if (a === b) return [];
    const hours = `${timeFormat.format(rehearsal.start)}〜${rehearsal.end === null ? "終了時刻未設定" : timeFormat.format(rehearsal.end)}`;
    return [{
      category: category.id,
      group: JSON.stringify([rehearsal.start, rehearsal.id, category.id]),
      heading: `■ ${dateFormat.format(rehearsal.start)} ${hours}\n稽古区分：${category.label}`,
      change: `${event.participantName}さん：${a} → ${b}`,
    }];
  }).sort((a, b) => a.group.localeCompare(b.group));
}

export function buildProjectLineText(projectName: string, kind: ChangeKind, rows: SummaryRow[], url: string) {
  const title = kind === "insertion" ? "折り込み情報変更" : "稽古出欠変更";
  const header = `【${title}のお知らせ】\n\n${projectName}\n\n変更：${rows.length}件`;
  const link = `\n\n詳細はSeisakuBoardでご確認ください。\n${url}`;
  let content = "";
  let group: string | undefined;
  let included = 0;
  const limit = 4_900;
  for (const row of rows) {
    const item = (group === row.group ? "" : `\n\n${row.heading}`) + (row.change ? `\n${row.change}` : "");
    if (header.length + content.length + item.length + link.length + 50 > limit) break;
    content += item;
    group = row.group;
    included++;
  }
  const truncated = included < rows.length ? `\n\nほか${rows.length - included}件（詳細は画面でご確認ください）` : "";
  return header + content + truncated + link;
}
