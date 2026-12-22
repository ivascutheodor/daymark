# Daymark

Every day leaves a mark. A small, dark desktop app for Mac and Windows that shows the hours you put in next to what they lead to.

- **Hours:** an open timer, or a full-screen countdown for working under pressure. It keeps running in the menu bar or tray, and doesn't count time while the laptop sleeps.
- **Effort grid:** one square per day, brighter the closer you get to your daily goal.
- **Problems:** LeetCode by difficulty, and Codeforces rating and solves from a public profile.
- **Internships:** each company and the stage you've reached.
- **Books:** pages read and books finished.
- **Year:** 1 January next to today, with optional targets.

## Your data

The app starts empty. On first launch you can start from zero or type in what you've already done, and change it later in **Settings → Starting numbers**.

Nothing you log is stored in this repository. It stays in the app's data folder on your laptop, as readable JSON.

To use two laptops, open **Settings → Choose folder** on each and pick the same OneDrive, Google Drive or iCloud Drive folder. Each laptop writes only its own file, and Daymark combines them.

## Install

Open the latest run under **Actions → Build** and download `Daymark-Windows` or `Daymark-Mac`. The app isn't signed with a paid certificate, so Windows may show an "unknown publisher" warning, and macOS may ask you to allow it in System Settings → Privacy & Security.

## Build it yourself

You need [Rust](https://rustup.rs). On Windows you also need the Microsoft C++ Build Tools. Node isn't used.

```
cargo install tauri-cli --version "^2" --locked
cd src-tauri
cargo tauri build
```

`cargo tauri dev` runs it without installing.

## Tests

- `cargo test` in `src-tauri` covers storage, merging and the timer. Add `-- --include-ignored` to check the live Codeforces connection too.
- `tests/stats.html` covers the totals and the year comparison. Serve the repository with `python3 -m http.server` and open `/tests/stats.html`.

## Layout

| Path | What it does |
|---|---|
| `src-tauri/src/store.rs` | Saves records and merges both laptops' files |
| `src-tauri/src/timer.rs` | The timer, including sleep and midnight |
| `src-tauri/src/codeforces.rs` | Reads a public Codeforces profile |
| `src-tauri/src/lib.rs` | Windows, menu bar and commands |
| `ui/js/stats.js` | Everything that is counted |
| `ui/js/app.js` | The screens |
