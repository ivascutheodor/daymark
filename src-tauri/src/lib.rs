mod codeforces;
mod store;
mod timer;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use store::{Record, Store};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use timer::{Tick, Timer};

type Res<T> = Result<T, String>;

/// Settings that belong to this laptop alone. Shared ones are ordinary records.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    device: String,
    data_dir: Option<PathBuf>,
}

struct App {
    config: Mutex<Config>,
    config_dir: PathBuf,
    default_dir: PathBuf,
    timer: Mutex<Option<Timer>>,
    /// Held while the data files are being changed.
    writing: Mutex<()>,
}

struct Tray {
    icon: TrayIcon,
    pause: MenuItem<tauri::Wry>,
    stop: MenuItem<tauri::Wry>,
    shown: Mutex<String>,
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

fn write_json(path: &Path, value: &impl Serialize) -> Res<()> {
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, text)
        .and_then(|_| fs::rename(&tmp, path))
        .map_err(|e| format!("Can't write {}: {e}", path.display()))
}

impl App {
    fn load(config_dir: PathBuf, default_dir: PathBuf) -> Res<Self> {
        fs::create_dir_all(&config_dir).map_err(|e| e.to_string())?;
        let path = config_dir.join("config.json");
        let saved = fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str(&t).ok());
        let config = match saved {
            Some(c) => c,
            None => {
                let c = Config { device: format!("{}-{:x}", std::env::consts::OS, now_ms()), data_dir: None };
                write_json(&path, &c)?;
                c
            }
        };
        // A timer that was running when the app quit comes back paused.
        let timer = fs::read_to_string(config_dir.join("timer.json"))
            .ok()
            .and_then(|t| serde_json::from_str::<Option<Timer>>(&t).ok())
            .flatten()
            .map(|mut t| {
                t.running = false;
                t
            });
        Ok(App {
            config: Mutex::new(config),
            config_dir,
            default_dir,
            timer: Mutex::new(timer),
            writing: Mutex::new(()),
        })
    }

    fn store(&self) -> Store {
        let c = self.config.lock().unwrap();
        Store {
            dir: c.data_dir.clone().unwrap_or_else(|| self.default_dir.clone()),
            device: c.device.clone(),
        }
    }

    fn put(&self, records: Vec<Record>) -> Res<()> {
        let _guard = self.writing.lock().unwrap();
        self.store().put(records, now_ms())
    }

    fn save_timer(&self) {
        let timer = self.timer.lock().unwrap().clone();
        let _ = write_json(&self.config_dir.join("timer.json"), &timer);
    }
}

/// Push the timer to the windows and the menu bar. Never call while holding the timer lock.
fn show_timer(app: &AppHandle) {
    let timer = app.state::<App>().timer.lock().unwrap().clone();
    let _ = app.emit("timer", &timer);
    let tray = app.state::<Tray>();
    let label = timer.as_ref().map(Timer::label).unwrap_or_default();
    {
        let mut shown = tray.shown.lock().unwrap();
        if *shown == label {
            return;
        }
        *shown = label.clone();
    }
    #[cfg(target_os = "macos")]
    let _ = tray.icon.set_title(Some(&label));
    let tip = if label.is_empty() { "Daymark".to_string() } else { format!("Daymark: {label}") };
    let _ = tray.icon.set_tooltip(Some(tip));
    let running = timer.as_ref().is_some_and(|t| t.running);
    let _ = tray.pause.set_text(if running { "Pause" } else { "Resume" });
    let _ = tray.pause.set_enabled(timer.as_ref().is_some_and(|t| !t.finished));
    let _ = tray.stop.set_enabled(timer.is_some());
}

fn timer_changed(app: &AppHandle) {
    app.state::<App>().save_timer();
    show_timer(app);
}

fn notify(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).sound("default").show();
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn stop_timer(app: &AppHandle, save: bool, done: Option<bool>) -> Res<bool> {
    let state = app.state::<App>();
    let sessions = {
        let mut timer = state.timer.lock().unwrap();
        let Some(t) = timer.as_mut() else { return Ok(false) };
        t.tick(now_ms(), &today());
        if save { t.sessions(done) } else { vec![] }
    };
    let saved = !sessions.is_empty();
    if saved {
        // If saving fails the timer stays, so the time isn't lost.
        state.put(sessions)?;
    }
    *state.timer.lock().unwrap() = None;
    timer_changed(app);
    let _ = app.emit("records", ());
    Ok(saved)
}

fn toggle_pause(app: &AppHandle) {
    if let Some(t) = app.state::<App>().timer.lock().unwrap().as_mut() {
        if t.running {
            t.tick(now_ms(), &today());
            t.running = false;
        } else {
            t.resume(now_ms());
        }
    }
    timer_changed(app);
}

fn tick_forever(app: AppHandle) {
    let mut n = 0u32;
    loop {
        std::thread::sleep(Duration::from_millis(500));
        n = n.wrapping_add(1);
        let state = app.state::<App>();
        let (tick, body) = {
            let mut timer = state.timer.lock().unwrap();
            let Some(t) = timer.as_mut() else { continue };
            if !t.running {
                continue;
            }
            let body = if t.goal.is_empty() {
                format!("{} is over. Open Daymark to log it.", t.area)
            } else {
                format!("Did you get it done? {}", t.goal)
            };
            (t.tick(now_ms(), &today()), body)
        };
        match tick {
            Tick::Quiet => {
                show_timer(&app);
                if n % 30 == 0 {
                    state.save_timer();
                }
            }
            Tick::Slept => {
                timer_changed(&app);
                notify(&app, "Timer paused", "Your laptop was asleep, so that time wasn't counted.");
            }
            Tick::Finished => {
                timer_changed(&app);
                notify(&app, "Time's up", &body);
                show_main(&app);
            }
        }
    }
}

#[tauri::command]
fn get_state(state: State<App>) -> Value {
    let store = state.store();
    let (records, warnings) = store.read();
    json!({
        "records": records,
        "warnings": warnings,
        "dataDir": store.dir,
        "synced": state.config.lock().unwrap().data_dir.is_some(),
        "timer": *state.timer.lock().unwrap(),
    })
}

#[tauri::command]
fn put_record(state: State<App>, record: Record) -> Res<()> {
    state.put(vec![record])
}

#[tauri::command]
fn delete_record(state: State<App>, id: String) -> Res<()> {
    let _guard = state.writing.lock().unwrap();
    state.store().delete(&id, now_ms())
}

#[tauri::command]
fn timer_start(app: AppHandle, area: String, goal: String, minutes: Option<i64>) -> Res<()> {
    if minutes.is_some_and(|m| !(1..=600).contains(&m)) {
        return Err("Pick between 1 and 600 minutes.".into());
    }
    {
        let state = app.state::<App>();
        let mut timer = state.timer.lock().unwrap();
        if timer.is_some() {
            return Err("A timer is already running.".into());
        }
        *timer = Some(Timer::new(area, goal, minutes.map(|m| m * 60_000), now_ms()));
    }
    timer_changed(&app);
    Ok(())
}

#[tauri::command]
fn timer_toggle(app: AppHandle) {
    toggle_pause(&app);
}

#[tauri::command]
fn timer_stop(app: AppHandle, save: bool, done: Option<bool>) -> Res<bool> {
    stop_timer(&app, save, done)
}

#[tauri::command]
async fn sync_codeforces(app: AppHandle, handle: String) -> Res<()> {
    let record = tauri::async_runtime::spawn_blocking(move || codeforces::fetch(&handle))
        .await
        .map_err(|e| e.to_string())??;
    app.state::<App>().put(vec![record])
}

/// Move to a shared folder. Existing data is copied there and the old folder is kept.
#[tauri::command]
async fn choose_data_dir(app: AppHandle) -> Res<bool> {
    let Some(picked) = app.dialog().file().blocking_pick_folder() else { return Ok(false) };
    let mut dir = picked.into_path().map_err(|e| e.to_string())?;
    if !dir.file_name().is_some_and(|n| n.eq_ignore_ascii_case("daymark")) {
        dir.push("Daymark");
    }
    let state = app.state::<App>();
    let _guard = state.writing.lock().unwrap();
    let old = state.store();
    if old.dir == dir {
        return Ok(false);
    }
    old.copy_to(&Store { dir: dir.clone(), device: old.device.clone() })?;
    let mut config = state.config.lock().unwrap();
    let next = Config { data_dir: Some(dir), ..config.clone() };
    write_json(&state.config_dir.join("config.json"), &next)?;
    *config = next;
    Ok(true)
}

// Async because creating a window from a blocking command can hang on Windows.
#[tauri::command]
async fn toggle_mini(app: AppHandle) -> Res<()> {
    if let Some(w) = app.get_webview_window("mini") {
        return w.close().map_err(|e| e.to_string());
    }
    WebviewWindowBuilder::new(&app, "mini", WebviewUrl::App("mini.html".into()))
        .title("Daymark timer")
        .inner_size(230.0, 64.0)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

fn build_tray(app: &AppHandle) -> tauri::Result<Tray> {
    let open = MenuItem::with_id(app, "open", "Open Daymark", true, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", "Pause", false, None::<&str>)?;
    let stop = MenuItem::with_id(app, "stop", "Stop and save", false, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Daymark", true, None::<&str>)?;
    let line = PredefinedMenuItem::separator(app)?;
    let line2 = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&open, &line, &pause, &stop, &line2, &quit])?;
    // The Mac menu bar recolours a black template. Windows needs the real icon.
    #[cfg(target_os = "macos")]
    let builder = TrayIconBuilder::new()
        .icon_templated(tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?);
    #[cfg(not(target_os = "macos"))]
    let builder = TrayIconBuilder::new()
        .icon(tauri::image::Image::from_bytes(include_bytes!("../icons/32x32.png"))?);
    let icon = builder
        .tooltip("Daymark")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "pause" => toggle_pause(app),
            "stop" => {
                if let Err(e) = stop_timer(app, true, None) {
                    notify(app, "Couldn't save your session", &e);
                }
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    Ok(Tray { icon, pause, stop, shown: Mutex::new(String::new()) })
}

pub fn run() {
    tauri::Builder::default()
        // Two copies on one laptop would write to the same file.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_main(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let state = App::load(app.path().app_config_dir()?, app.path().app_data_dir()?.join("data"))?;
            app.manage(state);
            app.manage(build_tray(app.handle())?);
            show_timer(app.handle());
            let handle = app.handle().clone();
            std::thread::spawn(move || tick_forever(handle));
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps the timer going. Quit is in the menu bar or tray.
            if let (WindowEvent::CloseRequested { api, .. }, "main") = (event, window.label()) {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_state,
            put_record,
            delete_record,
            timer_start,
            timer_toggle,
            timer_stop,
            sync_codeforces,
            choose_data_dir,
            toggle_mini
        ])
        .build(tauri::generate_context!())
        .expect("Daymark could not start")
        .run(|app, event| match event {
            RunEvent::Exit => app.state::<App>().save_timer(),
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => show_main(app),
            _ => {}
        });
}
