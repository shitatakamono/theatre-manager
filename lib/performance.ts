export type PerformanceInfo = {
  performanceName?: string;
  title?: string;
  subtitle?: string;
  organizer?: string;
  coOrganizer?: string;
  support?: string;
  durationMinutes?: number;
  seatsPerPerformance?: number;
  /** @deprecated 旧データの読み取り互換用。新規保存では使用しない。 */
  totalSeats?: number;
  hasIntermission: boolean;
  intermissionMinutes?: number;
  ageRestriction?: string;
  notice?: string;
  synopsis?: string;
};

export type VenueInfo = {
  name?: string;
  hall?: string;
  address?: string;
  url?: string;
  access?: string;
};

export type PerformanceShow = {
  id: string;
  date: string;
  openTime?: string;
  startTime?: string;
  endTimeOverride?: string;
  note?: string;
};

export type TicketInfo = {
  isPaid: boolean;
  advanceGeneral?: number;
  advanceStudent?: number;
  doorGeneral?: number;
  doorStudent?: number;
  note?: string;
};

export type CastMember = {
  id: string;
  personId?: string;
  order: number;
  name: string;
  affiliation?: string;
  role?: string;
  displayName?: string;
};

export type StaffMember = {
  id: string;
  personId?: string;
  /** 役職内の掲載順。旧データでは未設定のため配列順へフォールバックする。 */
  order?: number;
  name: string;
  creditName?: string;
};

export type StaffRole = {
  id: string;
  role: string;
  /** 役職そのものの掲載順。旧データでは未設定のため配列順へフォールバックする。 */
  order?: number;
  members: StaffMember[];
};

function staffRoleOrder(role: StaffRole, sourceIndex: number): number {
  return Number.isInteger(role.order) && (role.order ?? 0) > 0
    ? role.order!
    : sourceIndex + 1;
}

/**
 * 役職を明示順で並べ、未設定や同値の場合は現在の配列順を安定したフォールバックにする。
 */
export function sortStaffRoles(staff: readonly StaffRole[]): StaffRole[] {
  return staff
    .map((role, sourceIndex) => ({ role, sourceIndex }))
    .sort((left, right) => (
      staffRoleOrder(left.role, left.sourceIndex)
      - staffRoleOrder(right.role, right.sourceIndex)
      || left.sourceIndex - right.sourceIndex
    ))
    .map(({ role }) => role);
}

function staffMemberOrder(member: StaffMember, sourceIndex: number): number {
  return Number.isInteger(member.order) && (member.order ?? 0) > 0
    ? member.order!
    : sourceIndex + 1;
}

/**
 * 役職の表示順は維持し、各役職内の担当者だけを明示順で並べる。
 * order がない旧データや重複値は現在の配列順を安定したフォールバックにする。
 */
export function sortStaffMembers(members: readonly StaffMember[]): StaffMember[] {
  return members
    .map((member, sourceIndex) => ({ member, sourceIndex }))
    .sort((left, right) => (
      staffMemberOrder(left.member, left.sourceIndex)
      - staffMemberOrder(right.member, right.sourceIndex)
      || left.sourceIndex - right.sourceIndex
    ))
    .map(({ member }) => member);
}

export function getNextStaffMemberOrder(members: readonly StaffMember[]): number {
  const highestOrder = members.reduce((highest, member) => (
    Number.isInteger(member.order) && (member.order ?? 0) > highest
      ? member.order!
      : highest
  ), members.length);
  return highestOrder + 1;
}

export function moveStaffMember(
  staff: readonly StaffRole[],
  roleId: string,
  memberId: string,
  direction: "up" | "down"
): StaffRole[] {
  return staff.map((role) => {
    if (role.id !== roleId) return role;
    const members = sortStaffMembers(role.members);
    const currentIndex = members.findIndex((member) => member.id === memberId);
    const targetIndex = currentIndex + (direction === "up" ? -1 : 1);
    if (currentIndex < 0 || targetIndex < 0 || targetIndex >= members.length) return role;
    [members[currentIndex], members[targetIndex]] = [members[targetIndex], members[currentIndex]];
    return {
      ...role,
      members: members.map((member, index) => ({ ...member, order: index + 1 })),
    };
  });
}

export type ContactInfo = {
  name?: string;
  phone?: string;
  email?: string;
  website?: string;
  x?: string;
  instagram?: string;
  other?: string;
};

export type CreditType =
  | "support"
  | "sponsor"
  | "cooperation"
  | "grant"
  | "other";

export const PERFORMANCE_CREDIT_LABELS: Record<CreditType, string> = {
  support: "後援",
  sponsor: "協賛・スポンサー",
  cooperation: "協力",
  grant: "助成",
  other: "その他",
};

export type CreditInfo = {
  id: string;
  type: CreditType;
  name: string;
  displayName?: string;
  hasLogo: boolean;
  note?: string;
};

export type ProjectPerformanceData = {
  performanceInfo?: PerformanceInfo;
  venue?: VenueInfo;
  performances?: PerformanceShow[];
  tickets?: TicketInfo;
  cast?: CastMember[];
  staff?: StaffRole[];
  contact?: ContactInfo;
  credits?: CreditInfo[];
};

export type PerformanceSection = keyof ProjectPerformanceData;

export type PerformanceSectionMap = Required<ProjectPerformanceData>;

export const PERFORMANCE_SECTIONS: PerformanceSection[] = [
  "performanceInfo",
  "venue",
  "performances",
  "tickets",
  "cast",
  "staff",
  "contact",
  "credits",
];

export function isPerformanceSection(value: unknown): value is PerformanceSection {
  return (
    typeof value === "string" &&
    PERFORMANCE_SECTIONS.includes(value as PerformanceSection)
  );
}

export function calculateEndTime(
  startTime?: string,
  durationMinutes?: number
): string | undefined {
  if (!startTime || !durationMinutes || durationMinutes <= 0) return undefined;

  const [hours, minutes] = startTime.split(":").map(Number);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return undefined;

  const totalMinutes = (hours * 60 + minutes + durationMinutes) % (24 * 60);
  const endHours = Math.floor(totalMinutes / 60);
  const endMinutes = totalMinutes % 60;

  return `${String(endHours).padStart(2, "0")}:${String(endMinutes).padStart(2, "0")}`;
}

export function resolvePerformanceEndTime(
  show: Pick<PerformanceShow, "startTime" | "endTimeOverride">, durationMinutes?: number,
) {
  return show.endTimeOverride || calculateEndTime(show.startTime, durationMinutes);
}

export function parsePerformanceDate(value: unknown): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day ? date : null;
}

export function resolvePerformancePeriod(
  performances: unknown,
  legacy: { showStartDate?: unknown; startDate?: unknown; showEndDate?: unknown; endDate?: unknown } = {},
): { start: string | null; end: string | null } {
  const dates = Array.isArray(performances) ? performances.flatMap((show: unknown) => {
    const date = show && typeof show === "object" ? (show as { date?: unknown }).date : null;
    return typeof date === "string" && parsePerformanceDate(date) ? [date] : [];
  }).sort() : [];
  if (dates.length) return { start: dates[0], end: dates.at(-1)! };
  const firstValid = (...values: unknown[]) =>
    values.find((value): value is string => typeof value === "string" && parsePerformanceDate(value) !== null) ?? null;
  const start = firstValid(legacy.showStartDate, legacy.startDate);
  return { start, end: firstValid(legacy.showEndDate, legacy.endDate) ?? start };
}

export function formatPerformancePeriod({ start, end }: ReturnType<typeof resolvePerformancePeriod>) {
  return start && end && start !== end ? `${start} 〜 ${end}` : start ?? end ?? "期間未設定";
}

export function formatPerformanceDate(date: string): string {
  if (!date) return "日付未設定";

  const parsed = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;

  return new Intl.DateTimeFormat("ja-JP", {
    month: "numeric",
    day: "numeric",
    weekday: "short",
  }).format(parsed);
}

export function resolveSeatsPerPerformance(
  performanceInfo: PerformanceInfo | undefined,
  performanceCount: number
): number | undefined {
  const seatsPerPerformance = performanceInfo?.seatsPerPerformance;
  if (
    seatsPerPerformance !== undefined &&
    Number.isFinite(seatsPerPerformance) &&
    seatsPerPerformance >= 0
  ) {
    return seatsPerPerformance;
  }

  const legacyTotalSeats = performanceInfo?.totalSeats;
  if (
    legacyTotalSeats === undefined ||
    !Number.isFinite(legacyTotalSeats) ||
    legacyTotalSeats < 0 ||
    performanceCount <= 0
  ) {
    return undefined;
  }

  const legacySeatsPerPerformance = legacyTotalSeats / performanceCount;
  return Number.isInteger(legacySeatsPerPerformance)
    ? legacySeatsPerPerformance
    : undefined;
}

export function calculateTotalSeats(
  performanceInfo: PerformanceInfo | undefined,
  performanceCount: number
): number | undefined {
  if (performanceCount <= 0) return undefined;

  const seatsPerPerformance = resolveSeatsPerPerformance(
    performanceInfo,
    performanceCount
  );
  return seatsPerPerformance === undefined
    ? undefined
    : seatsPerPerformance * performanceCount;
}

export function normalizePerformanceData(
  data: ProjectPerformanceData
): ProjectPerformanceData {
  const performances = Array.isArray(data.performances) ? data.performances : [];

  return {
    performanceInfo: {
      ...data.performanceInfo,
      seatsPerPerformance: resolveSeatsPerPerformance(
        data.performanceInfo,
        performances.length
      ),
      hasIntermission: data.performanceInfo?.hasIntermission ?? false,
    },
    venue: data.venue ?? {},
    performances,
    tickets: {
      ...data.tickets,
      isPaid: data.tickets?.isPaid ?? false,
    },
    cast: Array.isArray(data.cast) ? data.cast : [],
    staff: Array.isArray(data.staff) ? data.staff : [],
    contact: data.contact ?? {},
    credits: Array.isArray(data.credits) ? data.credits : [],
  };
}

export function pickPerformanceData(
  source: ProjectPerformanceData
): ProjectPerformanceData {
  const result: ProjectPerformanceData = {};

  for (const section of PERFORMANCE_SECTIONS) {
    if (source[section] !== undefined) {
      Object.assign(result, { [section]: source[section] });
    }
  }

  return result;
}
