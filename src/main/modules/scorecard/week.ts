// Calendar weeks for the scorecard: Monday 00:00 to the next Monday 00:00 in
// local time, the same rule as the Mistakes view and the Orca plugin. Weeks
// are named by their ISO week, e.g. "2026-W50".

export interface WeekRange {
  id: string;
  start: Date;
  end: Date;
}

const pad = (n: number) => String(n).padStart(2, '0');
/** Whole days since 1970 of a local calendar date; daylight saving cannot shift it. */
const dayNumber = (d: Date) =>
  Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);

export function addDays(d: Date, days: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
}

/** Monday 00:00 local time of the week holding `at`. */
export function weekStart(at: Date): Date {
  const d = new Date(at.getFullYear(), at.getMonth(), at.getDate());
  return addDays(d, -((d.getDay() + 6) % 7));
}

/** The ISO week name of the week that starts on this Monday. */
export function weekName(monday: Date): string {
  const thursday = addDays(monday, 3);
  const year = thursday.getFullYear();
  const firstMonday = weekStart(new Date(year, 0, 4));
  const week = (dayNumber(monday) - dayNumber(firstMonday)) / 7 + 1;
  return `${year}-W${pad(week)}`;
}

export function weekOf(at: Date): WeekRange {
  const start = weekStart(at);
  return { id: weekName(start), start, end: addDays(start, 7) };
}

export function shiftWeek(week: WeekRange, weeks: number): WeekRange {
  return weekOf(addDays(week.start, weeks * 7));
}

export const WEEK_NAME = /^(\d{4})-W(\d{2})$/;

/**
 * parseWeek reads "this", "last" or an ISO week name such as "2026-W50".
 * It returns null for anything else, including a week 53 that year lacks.
 */
export function parseWeek(value: string, now: Date): WeekRange | null {
  const v = value.trim();
  if (v === 'this') return weekOf(now);
  if (v === 'last') return shiftWeek(weekOf(now), -1);
  const m = WEEK_NAME.exec(v);
  if (!m) return null;
  const year = Number(m[1]);
  const week = Number(m[2]);
  if (week < 1 || week > 53 || year < 2000 || year > 2999) return null;
  const monday = addDays(weekStart(new Date(year, 0, 4)), (week - 1) * 7);
  const range = weekOf(monday);
  return range.id === v ? range : null;
}

/** The local calendar date YYYY-MM-DD of a time. */
export function localDate(at: Date): string {
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}
