// Everything that is counted, as plain functions over the records.
// Dates are local "YYYY-MM-DD" strings, so comparing strings compares days.

/** Every company runs its own process, so each internship carries its own steps. */
export const FIRST_STEPS = ["Applied", "OA"];
export const DIFFICULTIES = [["easy", "Easy"], ["medium", "Medium"], ["hard", "Hard"]];

export const iso = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
// Noon keeps clock changes from shifting the day.
export const parse = (day) => new Date(`${day}T12:00:00`);
export const addDays = (day, n) => {
  const d = parse(day);
  d.setDate(d.getDate() + n);
  return iso(d);
};
export const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 86400000);

export const of = (records, kind) => records.filter((r) => r.kind === kind);
export const byId = (records, id) => records.find((r) => r.id === id);
const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);

export function secondsByDay(records) {
  const days = new Map();
  for (const s of of(records, "session")) days.set(s.date, (days.get(s.date) ?? 0) + s.seconds);
  return days;
}

/** 0 to 4: how brightly a day is lit, relative to the daily goal. */
export function level(seconds, goalHours) {
  if (!(seconds > 0)) return 0;
  const part = seconds / 3600 / goalHours;
  return part >= 1 ? 4 : part >= 0.5 ? 3 : part >= 0.25 ? 2 : 1;
}

/** Furthest step reached before `cutoff`, as an index into its steps, or -1. */
export function reached(internship, cutoff = "9999") {
  return internship.steps.findLastIndex((s) => s.date && s.date < cutoff);
}

/** Moving to a step dates it, and clears any later step set by mistake. */
export function moveTo(internship, index, day) {
  const steps = internship.steps.map((s, i) =>
    i < index ? s : { name: s.name, date: i === index ? s.date ?? day : null });
  return { ...internship, steps };
}

/** Rename, add or remove steps. Dates follow the name, or the position for a plain rename. */
export function setSteps(internship, names) {
  const old = internship.steps;
  const find = (name) => old.find((s) => s.name.toLowerCase() === name.toLowerCase());
  const steps = names.map((name, i) => {
    const renamed = names.length === old.length && !names.some((n) => n.toLowerCase() === old[i].name.toLowerCase());
    return { name, date: (find(name) ?? (renamed ? old[i] : null))?.date ?? null };
  });
  return { ...internship, steps };
}

/** Totals counting only what happened before `cutoff`. */
export function snapshot(records, cutoff = "9999") {
  const before = (kind) => of(records, kind).filter((r) => r.date < cutoff);
  const solved = before("leetcode");
  const count = (d) => sum(solved.filter((r) => r.difficulty === d), (r) => r.count);
  const interns = of(records, "internship");
  const cf = byId(records, "codeforces");
  const contests = (cf?.history ?? []).filter((c) => c.date < cutoff);
  const [easy, medium, hard] = [count("easy"), count("medium"), count("hard")];
  return {
    hours: sum(before("session"), (r) => r.seconds) / 3600,
    leetcode: easy + medium + hard,
    easy,
    medium,
    hard,
    rating: contests.length ? contests[contests.length - 1].rating : null,
    cfSolved: sum(Object.entries(cf?.solvedByDay ?? {}).filter(([d]) => d < cutoff), ([, n]) => n),
    applications: interns.filter((r) => reached(r, cutoff) >= 0).length,
    advanced: interns.filter((r) => reached(r, cutoff) >= 1).length,
    offers: interns.filter((r) => r.closed === "offer" && r.closedAt < cutoff).length,
    books: sum(before("book"), (r) => r.count),
    pages: sum(before("pages"), (r) => r.pages),
  };
}

/** What someone had already done before using Daymark. They type these in; nobody starts with any. */
export const STARTS = [
  { id: "start-easy", label: "LeetCode easy", field: "count", base: { kind: "leetcode", difficulty: "easy" } },
  { id: "start-medium", label: "LeetCode medium", field: "count", base: { kind: "leetcode", difficulty: "medium" } },
  { id: "start-hard", label: "LeetCode hard", field: "count", base: { kind: "leetcode", difficulty: "hard" } },
  { id: "start-book", label: "Books finished", field: "count", base: { kind: "book" } },
  { id: "start-pages", label: "Pages read", field: "pages", base: { kind: "pages" } },
];
export const isStart = (record) => STARTS.some((s) => s.id === record.id);
export const startValue = (records, { id, field }) => byId(records, id)?.[field] ?? 0;

/**
 * The records to save and delete so the starting numbers become `values`.
 * New ones are dated before this year, so they belong to its starting line
 * and don't look like progress made in it.
 */
export function startChanges(records, values, today) {
  const put = [];
  const remove = [];
  for (const start of STARTS) {
    const n = Math.max(0, Math.round(+values[start.id] || 0));
    if (n === startValue(records, start)) continue;
    const old = byId(records, start.id);
    if (n === 0) remove.push(old);
    else put.push({ date: `${+today.slice(0, 4) - 1}-12-31`, note: "Before Daymark", ...old, ...start.base, id: start.id, [start.field]: n });
  }
  return { put, remove };
}

/** The year's starting line next to where things stand now (or stood at its end). */
export function compare(records, year, today) {
  const start = `${year}-01-01`;
  const next = `${year + 1}-01-01`;
  const tomorrow = addDays(today, 1);
  const end = tomorrow < next ? tomorrow : next;
  return { start: snapshot(records, start), now: snapshot(records, end > start ? end : start) };
}

/** Share of the year that has passed, 0 to 1. */
export function yearProgress(year, today) {
  const total = daysBetween(`${year}-01-01`, `${year + 1}-01-01`);
  return Math.min(1, Math.max(0, (daysBetween(`${year}-01-01`, today) + 1) / total));
}
