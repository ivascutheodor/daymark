import { invoke, listen } from "./backend.js";
import { h, timerText } from "./dom.js";

function render(t) {
  document.body.replaceChildren(
    h("div.grow",
      h("div.small.muted.clip", t ? t.area + (t.finished ? ", time's up" : t.running ? "" : ", paused") : "No timer running"),
      t && h("div.time", timerText(t))),
    t && !t.finished ? h("button.x", { onclick: () => invoke("timer_toggle") }, t.running ? "Pause" : "Resume") : "",
    h("button.x", { "aria-label": "Close", onclick: () => invoke("toggle_mini") }, "✕"),
  );
}
listen("timer", (e) => render(e.payload));
render((await invoke("get_state")).timer);
