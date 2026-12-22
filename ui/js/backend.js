// Talks to the Rust side. Opened in a plain browser, it keeps throwaway data in
// localStorage instead, so the interface can be worked on without building the app.

const tauri = window.__TAURI__;

function browserBackend() {
  const load = () => JSON.parse(localStorage.getItem("records") ?? "{}");
  const save = (r) => localStorage.setItem("records", JSON.stringify(r));
  const listeners = {};
  const emit = (name, payload) => (listeners[name] ?? []).forEach((f) => f({ payload }));
  let timer = null;
  const show = () => emit("timer", timer && { ...timer });
  setInterval(() => {
    if (!timer?.running) return;
    timer.elapsedMs = Math.min(timer.elapsedMs + 1000, timer.durationMs ?? Infinity);
    if (timer.elapsedMs === timer.durationMs) Object.assign(timer, { running: false, finished: true });
    show();
  }, 1000);
  const commands = {
    get_state: () => ({ records: Object.values(load()), warnings: [], dataDir: "browser preview", synced: false, timer }),
    put_record: ({ record }) => save({ ...load(), [record.id]: record }),
    delete_record: ({ id }) => {
      const all = load();
      delete all[id];
      save(all);
    },
    timer_start: ({ area, goal, minutes }) => {
      timer = { area, goal, durationMs: minutes ? minutes * 60000 : null, elapsedMs: 0, running: true, finished: false };
      show();
    },
    timer_toggle: () => {
      timer.running = !timer.running;
      show();
    },
    timer_stop: () => {
      timer = null;
      show();
      return false;
    },
  };
  return {
    invoke: async (name, args) => {
      if (!commands[name]) throw "This only works in the app.";
      return commands[name](args);
    },
    listen: (name, f) => (listeners[name] ??= []).push(f),
  };
}

const backend = tauri ? { invoke: tauri.core.invoke, listen: tauri.event.listen } : browserBackend();
export const { invoke, listen } = backend;
