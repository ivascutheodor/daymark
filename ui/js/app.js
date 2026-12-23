import { invoke, listen } from "./backend.js";
import { clock, h, hm, timerText } from "./dom.js";
import {
  DIFFICULTIES, FIRST_STEPS, STARTS, addDays, byId, compare, daysBetween, isStart, iso, level, moveTo, of, parse,
  reached, secondsByDay, setSteps, snapshot, startChanges, startValue, yearProgress,
} from "./stats.js";

const AREAS = ["LeetCode", "Codeforces", "Maths", "Study", "Internships", "Reading", "Other"];
const PAGES = [
  ["today", "Today"], ["hours", "Hours"], ["problems", "Problems"],
  ["internships", "Internships"], ["books", "Books"], ["year", "Year"],
];
const $ = (id) => document.getElementById(id);
const today = () => iso(new Date());
const newId = (kind) => `${kind}-${crypto.randomUUID()}`;
const num = (n) => Math.round(n).toLocaleString("en");
const plural = (n, word) => `${num(n)} ${word}${n === 1 ? "" : "s"}`;
const nice = (day, opts = { day: "numeric", month: "short", year: "numeric" }) => parse(day).toLocaleDateString("en-GB", opts);

let state = { records: [], warnings: [], timer: null };
let page = "today";
let heatYear = new Date().getFullYear();
let editing = null; // the internship whose stages are being edited
let compareYear = Math.max(2027, new Date().getFullYear());
// Choices that should survive a redraw.
const pick = { area: "LeetCode", pressure: false, minutes: 45, goal: "" };

const settings = () => byId(state.records, "settings") ?? { id: "settings", kind: "settings" };
const dailyGoal = () => settings().dailyHours ?? 4;

/* ---------- saving ---------- */

let seen = "";
async function load(force) {
  const next = await invoke("get_state");
  const key = JSON.stringify([next.records, next.warnings, next.dataDir]);
  const typing = $("main").contains(document.activeElement) && document.activeElement.matches("input, select");
  if (!force && (key === seen || typing)) return;
  seen = key;
  state = next;
  render();
}

let toastTimer;
function toast(text, undo) {
  $("toast").replaceChildren(text, undo ? h("button.b.small", { onclick: () => { $("toast").hidden = true; run(undo); } }, "Undo") : "");
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), undo ? 6000 : 4500);
}

async function run(work) {
  try {
    await work();
  } catch (e) {
    toast(String(e?.message ?? e));
  }
  await load(true).catch((e) => toast(String(e)));
}

const put = (record) => invoke("put_record", { record });
const add = (record, message) => run(async () => {
  const r = { id: newId(record.kind), date: today(), ...record };
  await put(r);
  toast(message, () => invoke("delete_record", { id: r.id }));
});
const remove = (record, what) => run(async () => {
  await invoke("delete_record", { id: record.id });
  toast(`Deleted ${what}`, () => put(record));
});
const saveSettings = (change) => run(() => put({ ...settings(), ...change }));

/* ---------- small pieces ---------- */

const bar = (part, cls) =>
  h("div.bar", h(cls ? `i.${cls}` : "i", { style: { width: `${Math.min(1, Math.max(0, part || 0)) * 100}%` } }));

const choice = (options, value, onpick, label) =>
  h("div.choice", { role: "group", "aria-label": label }, options.map(([v, text]) =>
    h("button", { "aria-pressed": String(v === value), onclick: () => onpick(v) }, text)));

const field = (name, props = {}) => h("input", { name, "aria-label": props.placeholder ?? name, autocomplete: "off", ...props });
const dateField = () => field("date", { type: "date", value: today(), max: today(), required: true, placeholder: "Date" });
const select = (name, options, value) =>
  h("select", { name, "aria-label": name }, options.map(([v, t]) => h("option", { value: v, selected: v === value }, t)));

function form(onsubmit, ...children) {
  return h("form.row", {
    onsubmit: (e) => {
      e.preventDefault();
      onsubmit(Object.fromEntries(new FormData(e.target)));
    },
  }, children);
}

const removeButton = (record, what) => h("button.x", { "aria-label": `Delete ${what}`, onclick: () => remove(record, what) }, "✕");

function log(records, describe, emptyText) {
  if (!records.length) return h("p.empty", emptyText);
  const newest = [...records].sort((a, b) => b.date.localeCompare(a.date) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  const rows = (list) => list.map((r) => {
    const [text, value] = describe(r);
    return h("div", h("span.muted", isStart(r) ? "At the start" : nice(r.date)), h("span.clip", text), h("span", value), removeButton(r, "entry"));
  });
  const list = h("div.list.log", rows(newest.slice(0, 20)));
  if (newest.length <= 20) return list;
  const more = h("button.b.small", { onclick: () => { list.append(...rows(newest.slice(20))); more.remove(); } }, `Show all ${newest.length}`);
  return h("section", list, h("div", more));
}

function heatmap() {
  const days = secondsByDay(state.records);
  const [first, last, now] = [`${heatYear}-01-01`, `${heatYear}-12-31`, today()];
  const offset = (parse(first).getDay() + 6) % 7; // weeks start on Monday
  const cells = [];
  let active = 0;
  let total = 0;
  for (let i = 0, d = first; d <= last; d = addDays(d, 1), i++) {
    const s = days.get(d) ?? 0;
    if (s > 0) active++;
    total += s;
    const col = Math.floor((i + offset) / 7) + 1;
    if (d.endsWith("-01")) cells.push(h("span", { style: { gridColumn: col } }, nice(d, { month: "short" })));
    const cls = [s > 0 && `l${level(s, dailyGoal())}`, d > now && "future", d === now && "today"].filter(Boolean).join(".");
    cells.push(h(cls ? `i.${cls}` : "i", {
      style: { gridColumn: col, gridRow: ((i + offset) % 7) + 2 },
      "data-tip": `${nice(d, { weekday: "short", day: "numeric", month: "short" })}\n${s ? hm(s) : d > now ? "Still to come" : "No hours"}`,
    }));
  }
  const step = (n) => () => { heatYear += n; render(); };
  return h("section",
    h("div.row.between",
      h("h2", `Effort in ${heatYear}`),
      h("div.row",
        h("button.x", { "aria-label": "Previous year", onclick: step(-1) }, "‹"),
        h("button.x", { "aria-label": "Next year", onclick: step(1) }, "›"))),
    h("div.heat", { role: "img", "aria-label": `${hm(total)} over ${plural(active, "day")} in ${heatYear}` }, cells),
    h("div.row.between",
      h("span.small.muted", `${hm(total)} over ${plural(active, "day")}`),
      h("div.key", "Less", h("i"), h("i.l1"), h("i.l2"), h("i.l3"), h("i.l4"), `${dailyGoal()}h or more`)));
}

/* ---------- timer ---------- */

const stop = (save, done = null) => run(async () => {
  const saved = await invoke("timer_stop", { save, done });
  toast(saved ? "Session saved" : save ? "Under a minute, so it wasn't saved" : "Session discarded");
});

const startTimer = () => run(() => invoke("timer_start", {
  area: pick.area,
  goal: pick.pressure ? pick.goal.trim() : "",
  minutes: pick.pressure ? pick.minutes : null,
}).then(() => (pick.goal = "")));

function timerControls() {
  const t = state.timer;
  if (t && !t.durationMs) {
    return h("div.row",
      h("button.b.go", { onclick: () => stop(true) }, "Stop and save"),
      h("button.b", { onclick: () => run(() => invoke("timer_toggle")) }, t.running ? "Pause" : "Resume"),
      h("button.b", { onclick: () => run(() => invoke("toggle_mini")) }, "Float on top"),
      h("button.x", { onclick: () => stop(false) }, "Discard"),
      h("span.muted", { id: "timer-line" }));
  }
  const set = (change) => { Object.assign(pick, change); render(); };
  const presets = [25, 45, 60, 90];
  return h("section",
    h("div.row",
      choice(AREAS.map((a) => [a, a]), pick.area, (area) => set({ area }), "What you're working on"),
      choice([[false, "Open timer"], [true, "Under pressure"]], pick.pressure, (pressure) => set({ pressure }), "Kind of timer")),
    pick.pressure && h("div.row",
      choice(presets.map((m) => [m, `${m} min`]), pick.minutes, (minutes) => set({ minutes }), "Time limit"),
      field("minutes", {
        type: "number", min: 1, max: 600, value: pick.minutes, placeholder: "Minutes",
        onchange: (e) => set({ minutes: Math.min(600, Math.max(1, Math.round(+e.target.value) || 45)) }),
      }),
      field("goal", {
        class: "grow", maxlength: 120, value: pick.goal, placeholder: "What has to be done when time runs out?",
        oninput: (e) => (pick.goal = e.target.value),
        onkeydown: (e) => e.key === "Enter" && startTimer(),
      })),
    h("div", h("button.b.go", { onclick: startTimer }, pick.pressure ? `Start ${plural(pick.minutes, "minute")}` : "Start")));
}

function beep() {
  try {
    const audio = new AudioContext();
    [0, 0.25, 0.5].forEach((at) => {
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      gain.gain.value = 0.15;
      tone.frequency.value = 660;
      tone.connect(gain).connect(audio.destination);
      tone.start(audio.currentTime + at);
      tone.stop(audio.currentTime + at + 0.14);
    });
  } catch { /* the notification still arrives */ }
}

let pressureView = "";
function drawPressure() {
  const t = state.timer;
  const box = $("pressure");
  box.hidden = !t?.durationMs;
  if (box.hidden) {
    pressureView = "";
    return;
  }
  const left = t.durationMs - t.elapsedMs;
  box.classList.toggle("last", !t.finished && left <= Math.min(300000, t.durationMs / 5));
  const view = t.finished ? "finished" : t.running ? "running" : "paused";
  if (view !== pressureView) {
    if (view === "finished" && pressureView === "running") beep();
    pressureView = view;
    box.replaceChildren(
      h("p.muted", t.area),
      t.goal ? h("p.goal", t.goal) : "",
      h("div.clock", { role: "timer" }),
      bar(1),
      t.finished
        ? h("section",
            h("p.goal", "Time's up. Did you get it done?"),
            h("div.row", { style: { justifyContent: "center" } },
              h("button.b.go", { onclick: () => stop(true, true) }, "Got it done"),
              h("button.b", { onclick: () => stop(true, false) }, "Not finished")))
        : h("div.row",
            !t.running && h("button.b.go", { onclick: () => run(() => invoke("timer_toggle")) }, "Resume"),
            h("button.b", { onclick: () => stop(true, true) }, "Done early"),
            h("button.b", { onclick: () => stop(true, false) }, "Give up")));
  }
  box.querySelector(".clock").textContent = clock(left);
  box.querySelector(".bar > i").style.width = `${(left / t.durationMs) * 100}%`;
}

function drawTimer() {
  drawPressure();
  const t = state.timer;
  const running = t ? t.elapsedMs / 1000 : 0;
  const saved = secondsByDay(state.records).get(today()) ?? 0;
  if ($("today-hours")) {
    $("today-hours").textContent = hm(saved + running);
    $("today-bar").replaceChildren(bar((saved + running) / 3600 / dailyGoal()));
  }
  if ($("timer-line") && t) $("timer-line").textContent = `${t.area}, ${timerText(t)}${t.running ? "" : ", paused"}`;
}

listen("timer", ({ payload }) => {
  const shape = (t) => t && [t.running, t.finished, t.area].join();
  const changed = shape(payload) !== shape(state.timer);
  state.timer = payload;
  if (changed && page === "today") render();
  else drawTimer();
});
listen("records", () => load(true));

/* ---------- pages ---------- */

const logSolve = (difficulty, label) => add({ kind: "leetcode", difficulty, count: 1 }, `${label} problem added`);
const solveButtons = (small) => DIFFICULTIES.map(([d, label]) =>
  h(small ? "button.b.small" : "button.b", { onclick: () => logSolve(d, label) }, `+ ${label}`));

/* ---------- starting numbers ---------- */

// Remembered per laptop, not in the shared data.
const welcomed = () => localStorage.getItem("welcomed") === "yes";
const isNew = () => !welcomed() && !state.records.some((r) => r.kind !== "settings");
const doneWelcome = () => localStorage.setItem("welcomed", "yes");

const startFields = () => h("div.starts", STARTS.map((s) => h("label", s.label,
  field(s.id, { type: "number", min: 0, max: 1000000, step: 1, value: startValue(state.records, s) || "", placeholder: "0", "aria-label": s.label }))));

async function saveStarts(values) {
  const { put: changed, remove: gone } = startChanges(state.records, values, today());
  for (const r of changed) await put(r);
  for (const r of gone) await invoke("delete_record", { id: r.id });
}

const newInternship = (company, role = "") => moveTo({
  id: newId("internship"), kind: "internship", date: today(), company, role, steps: FIRST_STEPS.map((name) => ({ name, date: null })),
}, 0, today());

const chooseFolder = () => run(async () => {
  if (!(await invoke("choose_data_dir"))) return;
  doneWelcome();
  toast("This laptop now uses that folder");
});

function welcome() {
  return [
    h("section", h("h1", "Welcome to Daymark"),
      h("p.muted", "Start from zero, or add what you've already done. You can change all of this later in Settings.")),
    h("form.welcome", {
      onsubmit: (e) => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(e.target));
        run(async () => {
          await saveStarts(f);
          for (const name of f.companies.split(",").map((c) => c.trim()).filter(Boolean)) await put(newInternship(name));
          if (+f.goal !== dailyGoal()) await put({ ...settings(), dailyHours: +f.goal });
          doneWelcome();
        });
      },
    },
    h("section", h("h2", "Already done"), startFields()),
    h("section", h("h2", "Internships you've applied to"),
      field("companies", { maxlength: 600, placeholder: "Company names, separated by commas" })),
    h("section", h("h2", "Daily goal"),
      h("div.row", field("goal", { type: "number", min: 0.5, max: 24, step: 0.5, required: true, value: dailyGoal(), placeholder: "Hours a day" }), h("span.muted", "hours"))),
    h("div.row", h("button.b.go", "Save and start"),
      h("button.b", { type: "button", onclick: () => { doneWelcome(); render(); } }, "Start from zero"))),
    h("section", h("h2", "Already using Daymark on another laptop?"),
      h("p.muted", "Skip the form and pick the cloud folder you use there."),
      h("div", h("button.b", { onclick: chooseFolder }, "Choose folder"))),
  ];
}

const pages = {
  today() {
    const now = snapshot(state.records);
    const open = of(state.records, "internship").filter((i) => !i.closed);
    const best = of(state.records, "internship").reduce((a, b) => (a && reached(a) >= reached(b) ? a : b), null);
    const figure = (title, value, note, ...actions) =>
      h("div", h("h2", title), h("div.big", value), h("div.small.muted", note), h("div.row", actions));
    return [
      h("section",
        h("div.row.between",
          h("h1", nice(today(), { weekday: "long", day: "numeric", month: "long" })),
          h("span.muted", `${Math.round(yearProgress(new Date().getFullYear(), today()) * 100)}% of ${new Date().getFullYear()} gone`)),
        h("div.row", { style: { alignItems: "baseline", marginTop: "14px" } },
          h("div.huge", { id: "today-hours" }), h("span.muted", `of ${dailyGoal()}h today`)),
        h("div", { id: "today-bar" }),
        timerControls()),
      heatmap(),
      h("div.figures",
        figure("LeetCode", num(now.leetcode), `${now.easy} easy, ${now.medium} medium, ${now.hard} hard`, solveButtons(true)),
        figure("Codeforces", now.rating == null ? "Unrated" : num(now.rating), `${plural(now.cfSolved, "problem")} solved`,
          h("button.b.small", { onclick: () => go("problems") }, byId(state.records, "codeforces") ? "Open" : "Connect")),
        figure("Internships", num(now.applications),
          best ? `${open.length} open, furthest: ${best.steps[reached(best)]?.name ?? "none"}` : "No applications yet",
          h("button.b.small", { onclick: () => go("internships") }, "Open")),
        figure("Pages read", num(now.pages), `${plural(now.books, "book")} finished`,
          h("button.b.small", { onclick: () => go("books") }, "Add pages"))),
    ];
  },

  hours() {
    const days = secondsByDay(state.records);
    const sessions = of(state.records, "session");
    const total = [...days.values()].reduce((a, b) => a + b, 0);
    const recent = Array.from({ length: 30 }, (_, i) => addDays(today(), i - 29));
    const top = Math.max(dailyGoal() * 1.15, ...recent.map((d) => (days.get(d) ?? 0) / 3600));
    const byArea = new Map();
    for (const s of sessions) byArea.set(s.area, (byArea.get(s.area) ?? 0) + s.seconds);
    const areas = [...byArea].sort((a, b) => b[1] - a[1]);
    const tries = sessions.filter((s) => s.pressure?.done != null);
    return [
      h("h1", "Hours"),
      h("div.figures.three",
        h("div", h("h2", "Total"), h("div.big", hm(total)), h("div.small.muted", `over ${plural(days.size, "day")}`)),
        h("div", h("h2", "Average day worked"), h("div.big", hm(days.size ? total / days.size : 0)), h("div.small.muted", `goal is ${dailyGoal()}h`)),
        h("div", h("h2", "Under pressure"),
          h("div.big", tries.length ? `${tries.filter((s) => s.pressure.done).length} of ${tries.length}` : "None yet"),
          h("div.small.muted", "finished in time"))),
      h("section",
        h("h2", "Last 30 days"),
        h("div.cols",
          recent.map((d) => {
            const s = days.get(d) ?? 0;
            return h("div", { "data-tip": `${nice(d, { weekday: "short", day: "numeric", month: "short" })}\n${s ? hm(s) : "No hours"}` },
              s > 0 && h("i", { style: { height: `${(s / 3600 / top) * 100}%` } }));
          }),
          h("div.goal", { style: { bottom: `${(dailyGoal() / top) * 100}%` } }, h("span", `${dailyGoal()}h goal`))),
        h("div.axis", h("span", nice(recent[0], { day: "numeric", month: "short" })), h("span", "Today"))),
      areas.length > 0 && h("section",
        h("h2", "Where the hours went"),
        h("div.list.areas", areas.map(([a, s]) => h("div", h("span", a), bar(s / areas[0][1]), h("span.right", hm(s)))))),
      h("section",
        h("h2", "Add hours you didn't time"),
        form((f) => {
          const seconds = (+f.hours || 0) * 3600 + (+f.minutes || 0) * 60;
          if (!seconds) return toast("Enter some hours or minutes first");
          add({ kind: "session", date: f.date, seconds, area: f.area }, `${hm(seconds)} added`);
        },
        dateField(), select("area", AREAS.map((a) => [a, a]), pick.area),
        field("hours", { type: "number", min: 0, max: 24, placeholder: "Hours" }),
        field("minutes", { type: "number", min: 0, max: 59, placeholder: "Minutes" }),
        h("button.b", "Add"))),
      h("section",
        h("h2", "Sessions"),
        log(sessions, (s) => {
          const p = s.pressure;
          const result = p && `${p.minutes} min limit${p.done == null ? "" : p.done ? ", done in time" : ", not finished"}`;
          return [[s.area, result, p?.goal].filter(Boolean).join(" · "), hm(s.seconds)];
        }, "Start a timer on Today and your sessions will show up here.")),
    ];
  },

  problems() {
    const now = snapshot(state.records);
    const cf = byId(state.records, "codeforces");
    const connect = (handle) => run(async () => {
      toast("Checking Codeforces…");
      await invoke("sync_codeforces", { handle });
      toast("Codeforces is up to date");
    });
    return [
      h("h1", "Problems"),
      h("section",
        h("div.row.between", h("h2", `LeetCode, ${now.leetcode} solved`),
          h("button.x", { onclick: () => go("settings") }, "Edit starting numbers")),
        h("div.figures.three", DIFFICULTIES.map(([d, label]) =>
          h("div", h("span.muted", label), h("div.big", num(now[d])),
            h("div.row", h("button.b.small", { onclick: () => logSolve(d, label) }, "+ 1"))))),
        form((f) => add({ kind: "leetcode", date: f.date, difficulty: f.difficulty, count: +f.count }, `${plural(+f.count, "problem")} added`),
          h("span.muted", "Add several"), dateField(), select("difficulty", DIFFICULTIES, "medium"),
          field("count", { type: "number", min: 1, max: 5000, required: true, placeholder: "Count" }), h("button.b", "Add"))),
      h("section",
        h("h2", "Codeforces"),
        cf
          ? [
              h("div.figures.three",
                h("div", h("span.muted", "Rating"), h("div.big", now.rating == null ? "Unrated" : num(now.rating)),
                  h("div.small.muted", now.rating == null ? "You get one after your first rated contest" : `best ${Math.max(...cf.history.map((c) => c.rating))}`)),
                h("div", h("span.muted", "Solved"), h("div.big", num(now.cfSolved))),
                h("div", h("span.muted", "Rated contests"), h("div.big", num(cf.history.length)))),
              cf.history.length > 1 && ratingLine(cf.history),
              h("div.row",
                h("span.muted", `${cf.handle}, updated ${new Date(cf.syncedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}`),
                h("button.b.small", { onclick: () => connect(cf.handle) }, "Update now"),
                h("button.x", { onclick: () => remove(cf, "Codeforces profile") }, "Disconnect")),
            ]
          : [
              h("p.muted", "Once you have an account, enter your handle. Your rating and solved problems then fill in by themselves."),
              form((f) => connect(f.handle.trim()), field("handle", { required: true, placeholder: "Codeforces handle", spellcheck: "false" }), h("button.b", "Connect")),
            ]),
      h("section",
        h("h2", "LeetCode log"),
        log(of(state.records, "leetcode"), (r) => [r.note ?? DIFFICULTIES.find(([d]) => d === r.difficulty)?.[1], `${r.count}${r.note ? ` ${r.difficulty}` : ""}`],
          "No problems yet. Add one above when you solve it.")),
    ];
  },

  internships() {
    const all = of(state.records, "internship").sort((a, b) => !!a.closed - !!b.closed || reached(b) - reached(a) || a.company.localeCompare(b.company));
    const now = snapshot(state.records);
    const edit = (id) => { editing = editing === id ? null : id; render(); document.querySelector("[name=steps]")?.focus(); };
    const track = (r) => {
      const at = reached(r);
      const columns = Math.max(5, r.steps.length);
      const left = columns - r.steps.length;
      return h("div.track", { style: { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } },
        r.steps.map((s, i) =>
          h(["button", i <= at && "on", i === at && "now"].filter(Boolean).join("."), {
            "aria-pressed": String(i === at),
            "data-tip": s.date ? `${s.name}, logged ${nice(s.date)}` : `Move to ${s.name}`,
            onclick: () => i !== at && run(async () => {
              await put(moveTo(r, i, today()));
              toast(`${r.company} moved to ${s.name}`, () => put(r));
            }),
          }, s.name)),
        // What comes next isn't known yet, so the line just stays empty.
        left > 0 && h("div.rest", { style: { gridColumn: `span ${left}` } }));
    };
    const editor = (r) => h("div.editor", form((f) => {
      const names = f.steps.split(",").map((n) => n.trim()).filter(Boolean);
      if (!names.length) return toast("Keep at least one stage");
      if (new Set(names.map((n) => n.toLowerCase())).size < names.length) return toast("Give each stage a different name");
      editing = null;
      run(async () => {
        await put(setSteps(r, names));
        toast(`Stages for ${r.company} updated`, () => put(r));
      });
    },
    field("steps", { class: "grow", maxlength: 300, value: r.steps.map((s) => s.name).join(", "), placeholder: "Stages, separated by commas" }),
    h("button.b", "Save stages")));
    return [
      h("h1", "Internships"),
      form((f) => add(newInternship(f.company.trim(), f.role.trim()), `${f.company.trim()} added`),
        field("company", { required: true, maxlength: 60, placeholder: "Company", pattern: ".*\\S.*" }),
        field("role", { maxlength: 60, placeholder: "Role (optional)" }),
        h("button.b.go", "Add")),
      all.length
        ? h("section",
            h("p.muted", `${now.applications} applied, ${now.advanced} got past applying, ${plural(now.offers, "offer")}`),
            h("div.list.intern", all.map((r) =>
              h(r.closed && r.closed !== "offer" ? "div.closed" : "div",
                h("div.clip", h("div.clip", r.company), r.role && h("div.small.muted.clip", r.role)),
                track(r),
                h("select", { "aria-label": `Status of ${r.company}`, onchange: (e) => {
                  const closed = e.target.value || null;
                  e.target.blur();
                  run(() => put({ ...r, closed, closedAt: closed && today() }));
                } },
                  [["", "Open"], ["offer", "Offer"], ["rejected", "Rejected"], ["withdrawn", "Withdrawn"]].map(([v, t]) => h("option", { value: v, selected: (r.closed ?? "") === v }, t))),
                h("button.x", { "aria-expanded": String(editing === r.id), "aria-label": `Edit stages of ${r.company}`, onclick: () => edit(r.id) }, "Stages"),
                removeButton(r, r.company),
                editing === r.id && editor(r)))),
            h("p.small.muted", "Click a stage to move there. Use Stages to match how each company really does it."))
        : h("p.empty", "Add the first company you've applied to."),
    ];
  },

  books() {
    const now = snapshot(state.records);
    const entries = state.records.filter((r) => r.kind === "pages" || r.kind === "book");
    return [
      h("h1", "Books"),
      h("div.figures.two",
        h("div", h("h2", "Pages read"), h("div.big", num(now.pages)), h("div.small.muted", "including books you didn't finish")),
        h("div", h("h2", "Books finished"), h("div.big", num(now.books)),
          h("div.row", h("button.b.small", { onclick: () => add({ kind: "book", count: 1 }, "Finished book added") }, "+ 1")))),
      form((f) => add({ kind: "pages", date: f.date, pages: +f.pages }, `${plural(+f.pages, "page")} added`),
        dateField(), field("pages", { type: "number", min: 1, max: 5000, required: true, placeholder: "Pages" }), h("button.b.go", "Add pages")),
      h("section", h("h2", "Log"),
        log(entries, (r) => (r.kind === "book" ? [r.note ?? "Finished a book", plural(r.count, "book")] : [r.note ?? "Read", plural(r.pages, "page")]), "Add the pages you read today, even if you never finish the book.")),
    ];
  },

  year() {
    const { start, now } = compare(state.records, compareYear, today());
    const progress = yearProgress(compareYear, today());
    const wait = daysBetween(today(), `${compareYear}-01-01`);
    const targets = settings().targets?.[compareYear] ?? {};
    const setTarget = (key, value) => {
      const next = { ...targets };
      if (value > 0) next[key] = value;
      else delete next[key];
      saveSettings({ targets: { ...settings().targets, [compareYear]: next } });
    };
    const over = progress === 1;
    const rows = [
      ["hours", "Hours worked"], ["leetcode", "LeetCode solved"], ["easy", "Easy"], ["medium", "Medium"], ["hard", "Hard"],
      ["rating", "Codeforces rating"], ["cfSolved", "Codeforces solved"], ["applications", "Applications"],
      ["advanced", "Got past applying"], ["offers", "Offers"], ["books", "Books finished"], ["pages", "Pages read"],
    ];
    const step = (n) => () => { compareYear += n; render(); };
    return [
      h("section",
        h("div.row.between", h("h1", `${compareYear}, start to finish`),
          h("div.row", h("button.x", { "aria-label": "Previous year", onclick: step(-1) }, "‹"), h("button.x", { "aria-label": "Next year", onclick: step(1) }, "›"))),
        bar(progress),
        h("p.muted", wait > 0
          ? `${compareYear} starts in ${plural(wait, "day")}. Whatever you log until then becomes your starting line.`
          : over ? `${compareYear} is complete.` : `${Math.round(progress * 100)}% of the year gone, ${plural(daysBetween(today(), `${compareYear}-12-31`), "day")} left.`)),
      h("div.list.compare", rows.map(([key, label]) => {
        const [a, b, target] = [start[key] ?? 0, now[key] ?? 0, targets[key]];
        const top = Math.max(a, b, target ?? 0);
        const show = (v) => (v == null ? "None" : num(v));
        const gain = Math.round(b) - Math.round(a);
        return h("div",
          h("span", label),
          h("div.pair",
            "1 Jan", bar(a / top, "start"), h("span.right", show(start[key])),
            over ? "31 Dec" : "Now", bar(b / top), h("b.right", show(now[key]))),
          h(gain ? "span.gain" : "span.gain.muted", `${gain < 0 ? "−" : "+"}${num(Math.abs(gain))}`),
          h("label", "Target", field(key, { type: "number", min: 0, value: target ?? "", placeholder: "None", "aria-label": `${label} target for the end of ${compareYear}`,
            onchange: (e) => setTarget(key, +e.target.value) })));
      })),
    ];
  },

  settings() {
    return [
      h("h1", "Settings"),
      h("section",
        h("h2", "Daily goal"),
        h("div.row", field("goal", { type: "number", min: 0.5, max: 24, step: 0.5, value: dailyGoal(), placeholder: "Hours a day",
          onchange: (e) => +e.target.value > 0 && saveSettings({ dailyHours: Math.min(24, +e.target.value) }) }),
        h("span.muted", "hours. A day glows fully once you reach it."))),
      h("section",
        h("h2", "Starting numbers"),
        h("p.muted", "What you had done before Daymark. Anything you log is added on top."),
        h("form.welcome", {
          onsubmit: (e) => {
            e.preventDefault();
            const f = Object.fromEntries(new FormData(e.target));
            run(async () => {
              await saveStarts(f);
              toast("Starting numbers saved");
            });
          },
        }, startFields(), h("div", h("button.b", "Save numbers")))),
      h("section",
        h("h2", "Internships"),
        h("p.muted", "Add or delete companies, and set each one's stages, on the Internships page."),
        h("div", h("button.b", { onclick: () => go("internships") }, "Open Internships"))),
      h("section",
        h("h2", "Use it on both laptops"),
        h("p.muted", "Pick the same OneDrive, Google Drive or iCloud Drive folder on each laptop. Each one writes its own file there, and Daymark combines them."),
        h("p.small.muted", { style: { overflowWrap: "anywhere" } }, `Data is in ${state.dataDir}`),
        h("div", h("button.b", { onclick: chooseFolder }, state.synced ? "Change folder" : "Choose folder"))),
    ];
  },
};

function ratingLine(history) {
  const [W, H] = [900, 150];
  const values = history.map((c) => c.rating);
  const [lo, hi] = [Math.min(...values), Math.max(...values)];
  const t0 = parse(history[0].date).getTime();
  const span = parse(history[history.length - 1].date).getTime() - t0 || 1;
  const x = (c) => ((parse(c.date) - t0) / span) * W;
  const y = (c) => H - 10 - ((c.rating - lo) / (hi - lo || 1)) * (H - 20);
  const make = (tag, attrs) => {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };
  const svg = make("svg", { class: "line", viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", role: "img", "aria-label": `Rating from ${values[0]} to ${values.at(-1)}` });
  svg.append(make("polyline", { points: history.map((c) => `${x(c)},${y(c)}`).join(" "), fill: "none", stroke: "#ffc24b", "stroke-width": 2, "stroke-linejoin": "round", "vector-effect": "non-scaling-stroke" }));
  // One wide, invisible strip per contest, so hovering doesn't need precision.
  history.forEach((c, i) => {
    const left = i ? (x(history[i - 1]) + x(c)) / 2 : 0;
    const right = i < history.length - 1 ? (x(c) + x(history[i + 1])) / 2 : W;
    svg.append(make("rect", { x: left, y: 0, width: Math.max(0, right - left), height: H, fill: "transparent", "data-tip": `${c.rating}\n${c.contest}\n${nice(c.date)}` }));
  });
  return h("section", h("div.axis", h("span", `Highest ${hi}, lowest ${lo}`)), svg, h("div.axis", h("span", nice(history[0].date)), h("span", nice(history.at(-1).date))));
}

/* ---------- drawing ---------- */

function go(next) {
  page = next;
  $("main").scrollTop = 0;
  render();
}

let drawnPage;
function render() {
  const link = ([key, label], cls = "button") => h(cls, { "aria-current": key === page && "page", onclick: () => go(key) }, label);
  $("nav").replaceChildren(...PAGES.map((p) => link(p)), link(["settings", "Settings"], "button.end"));
  const scroll = drawnPage === page ? $("main").scrollTop : 0;
  $("main").replaceChildren(h("div", state.warnings.map((w) => h("p.empty", w)), page === "today" && isNew() && !state.timer && !state.warnings.length ? welcome() : pages[page]()));
  $("main").scrollTop = scroll;
  $("tip").hidden = true;
  drawnPage = page;
  drawTimer();
}

document.addEventListener("mousemove", (e) => {
  const target = e.target.closest?.("[data-tip]");
  const tip = $("tip");
  tip.hidden = !target;
  if (!target) return;
  tip.textContent = target.dataset.tip;
  tip.style.left = `${Math.min(e.clientX + 12, innerWidth - tip.offsetWidth - 8)}px`;
  tip.style.top = `${Math.max(8, e.clientY - tip.offsetHeight - 10)}px`;
});

// Pick up what the other laptop wrote, and notice when a new day starts.
let lastDay = today();
const refresh = () => {
  const newDay = lastDay !== today();
  lastDay = today();
  load(newDay).catch((e) => toast(String(e)));
};
addEventListener("focus", refresh);
setInterval(refresh, 30000);

await load(true);

// Refresh Codeforces quietly once every few hours. Being offline is fine.
const cf = byId(state.records, "codeforces");
if (cf && Date.now() - cf.syncedAt > 6 * 3600000) {
  invoke("sync_codeforces", { handle: cf.handle }).then(() => load(), () => {});
}
