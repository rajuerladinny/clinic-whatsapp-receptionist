// Time helpers. Appointment dates and times are stored in clinic local time
// (YYYY-MM-DD and HH:MM) plus a UTC timestamp for scheduling.

export interface LocalParts {
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
  hour: number;
  weekday: "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
}

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

export function localParts(utcMs: number, timeZone: string): LocalParts {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const p = Object.fromEntries(fmt.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  return {
    date,
    time: `${p.hour}:${p.minute}`,
    hour: Number(p.hour),
    weekday: weekdayOf(date),
  };
}

/** Date.parse alone silently rolls dates such as 2027-02-29 into March. */
export function isCalendarDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(date + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

export function weekdayOf(date: string): LocalParts["weekday"] {
  return WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()];
}

/** Convert a clinic-local date and time to a UTC timestamp (ms). */
export function localToUtc(date: string, time: string, timeZone: string): number {
  const guess = Date.parse(`${date}T${time}:00Z`);
  // Work out the zone offset at that moment and correct for it (twice for DST edges).
  let utc = guess;
  for (let i = 0; i < 2; i++) {
    const p = localParts(utc, timeZone);
    const shown = Date.parse(`${p.date}T${p.time}:00Z`);
    utc += guess - shown;
  }
  return utc;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function toMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

export function fromMinutes(mins: number): string {
  return `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
}

/** "Mon 15 Dec" style label for a date. */
export function dayLabel(date: string): string {
  return new Date(`${date}T12:00:00Z`)
    .toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
    .replace(",", "");
}

/** "Mon 15 Dec, 10:30 AM" style label for patients. */
export function friendly(date: string, time: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  const day = d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const mins = toMinutes(time);
  const h = Math.floor(mins / 60);
  const ampm = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${day}, ${h12}:${String(mins % 60).padStart(2, "0")} ${ampm}`;
}
