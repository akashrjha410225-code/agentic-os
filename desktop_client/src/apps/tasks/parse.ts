export interface ParsedTask {
  title: string;
  due_at: string | null;
  priority: number;
  list?: string;
}

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Parse phrases like "call mom tomorrow 5pm !high #personal". Pure + dependency free. */
export function parseQuickAdd(input: string, now = new Date()): ParsedTask {
  let s = ` ${input.trim()} `;
  let priority = 0;
  let list: string | undefined;
  let date: Date | null = null;
  let hour: number | null = null;
  let minute = 0;

  const take = (re: RegExp, fn: (m: RegExpExecArray) => void) => {
    const m = re.exec(s);
    if (m) {
      fn(m);
      s = s.replace(m[0], " ");
    }
  };

  take(/\s!(urgent|high|hi|h|medium|med|m|low|l|[0-3])(?=\s)/i, (m) => {
    const k = m[1].toLowerCase();
    priority = /^[0-3]$/.test(k) ? Number(k) : k.startsWith("u") || k.startsWith("h") ? 3 : k.startsWith("m") ? 2 : 1;
  });
  take(/\s#([\w-]+)(?=\s)/, (m) => (list = m[1]));

  const base = new Date(now);
  base.setSeconds(0, 0);

  take(/\sin\s+(\d+)\s*(minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w)(?=\s)/i, (m) => {
    const n = Number(m[1]);
    const u = m[2].toLowerCase();
    const d = new Date(base);
    if (u.startsWith("m")) d.setMinutes(d.getMinutes() + n);
    else if (u.startsWith("h")) d.setHours(d.getHours() + n);
    else if (u.startsWith("d")) d.setDate(d.getDate() + n);
    else d.setDate(d.getDate() + 7 * n);
    date = d;
    if (u.startsWith("m") || u.startsWith("h")) {
      hour = d.getHours();
      minute = d.getMinutes();
    }
  });

  if (!date) {
    take(/\s(today|tonight|tomorrow|tmrw|tom)(?=\s)/i, (m) => {
      const d = new Date(base);
      const k = m[1].toLowerCase();
      if (k.startsWith("t") && k !== "today" && k !== "tonight") d.setDate(d.getDate() + 1);
      if (k === "tonight") hour = 20;
      date = d;
    });
  }
  if (!date) {
    take(/\s(?:next\s+|on\s+)?(sun|mon|tue|wed|thu|fri|sat)[a-z]*(?=\s)/i, (m) => {
      const idx = DAYS.findIndex((d) => d.startsWith(m[1].toLowerCase()));
      const d = new Date(base);
      let diff = (idx - d.getDay() + 7) % 7;
      if (diff === 0) diff = 7;
      d.setDate(d.getDate() + diff);
      date = d;
    });
  }
  if (!date) {
    take(/\s(\d{4})-(\d{1,2})-(\d{1,2})(?=\s)/, (m) => (date = new Date(+m[1], +m[2] - 1, +m[3])));
  }
  if (!date) {
    take(/\s(\d{1,2})\/(\d{1,2})(?=\s)/, (m) => {
      const d = new Date(base.getFullYear(), +m[1] - 1, +m[2]);
      if (d < new Date(now.getFullYear(), now.getMonth(), now.getDate())) d.setFullYear(d.getFullYear() + 1);
      date = d;
    });
  }
  if (!date) {
    take(new RegExp(`\\s(?:on\\s+)?(${MONTHS.join("|")})[a-z]*\\.?\\s+(\\d{1,2})(?=\\s)`, "i"), (m) => {
      const d = new Date(base.getFullYear(), MONTHS.indexOf(m[1].toLowerCase()), +m[2]);
      if (d < new Date(now.getFullYear(), now.getMonth(), now.getDate())) d.setFullYear(d.getFullYear() + 1);
      date = d;
    });
  }

  if (hour === null || hour === 20) {
    const tonight = hour === 20;
    let found = false;
    take(/\s(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)(?=\s)/i, (m) => {
      let h = Number(m[1]) % 12;
      if (/^p/i.test(m[3])) h += 12;
      hour = h;
      minute = m[2] ? Number(m[2]) : 0;
      found = true;
    });
    if (!found) {
      take(/\s(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)(?=\s)/, (m) => {
        hour = Number(m[1]);
        minute = Number(m[2]);
        found = true;
      });
    }
    if (!found) {
      take(/\sat\s+(\d{1,2})(?=\s)/i, (m) => {
        let h = Number(m[1]);
        if (h >= 1 && h <= 7) h += 12;
        hour = h;
        minute = 0;
        found = true;
      });
    }
    if (!found && tonight) hour = 20;
  }
  if (hour === null) {
    take(/\s(morning|noon|afternoon|evening|eod)(?=\s)/i, (m) => {
      const k = m[1].toLowerCase();
      hour = k === "morning" ? 9 : k === "noon" ? 12 : k === "afternoon" ? 15 : k === "evening" ? 18 : 17;
      minute = 0;
    });
  }

  let due: Date | null = date;
  if (hour !== null) {
    if (!due) {
      due = new Date(base);
      due.setHours(hour, minute, 0, 0);
      if (due <= now) due.setDate(due.getDate() + 1);
    } else {
      (due as Date).setHours(hour, minute, 0, 0);
    }
  } else if (due && !(/\sin\s/.test(` ${input} `))) {
    (due as Date).setHours(9, 0, 0, 0);
  }

  const title = s.replace(/\s+/g, " ").trim().replace(/^(to|:|-)\s+/i, "");
  return { title: title || input.trim(), due_at: due ? (due as Date).toISOString() : null, priority, list };
}
