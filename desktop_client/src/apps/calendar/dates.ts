export const sod = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const addMonths = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth() + n, 1);
export const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
export const startOfWeek = (d: Date) => addDays(sod(d), -sod(d).getDay());
export const pad = (n: number) => String(n).padStart(2, "0");
export const toInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const toDateInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const fmtTime = (d: Date) => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export interface CalEvent {
  id: string;
  title: string;
  description: string;
  start: string;
  end: string;
  all_day: boolean;
  color: string;
  location: string;
  remind_minutes: number | null;
  recurrence: null | "daily" | "weekly" | "monthly";
}
export interface Occ { ev: CalEvent; start: Date; end: Date; key: string }

/** expand recurring events into occurrences overlapping [from,to) */
export function expand(events: CalEvent[], from: Date, to: Date): Occ[] {
  const out: Occ[] = [];
  const seen = new Set<string>();
  for (const ev of events) {
    const s = new Date(ev.start);
    let e = new Date(ev.end || ev.start);
    if (isNaN(+s)) continue;
    if (isNaN(+e) || e < s) e = s;
    const dur = +e - +s;
    const push = (st: Date) => {
      const en = new Date(+st + dur);
      const key = `${ev.id}@${+st}`;
      if (seen.has(key)) return;
      if (+en >= +from && +st < +to) { seen.add(key); out.push({ ev, start: st, end: en, key }); }
    };
    if (!ev.recurrence) { push(s); continue; }
    let cur = new Date(s);
    let guard = 0;
    while (+cur < +to && guard++ < 1500) {
      if (+new Date(+cur + dur) >= +from) push(new Date(cur));
      if (ev.recurrence === "daily") cur = addDays(cur, 1);
      else if (ev.recurrence === "weekly") cur = addDays(cur, 7);
      else { const d = new Date(cur); d.setMonth(d.getMonth() + 1); cur = d; }
    }
  }
  return out.sort((a, b) => +a.start - +b.start);
}
