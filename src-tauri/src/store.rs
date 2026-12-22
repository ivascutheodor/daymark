//! Records on disk.
//!
//! Every laptop writes only to its own `daymark-<device>.json`. Reading merges
//! all of those files, and the newest version of each record wins. A cloud
//! folder can therefore sync the directory without two laptops ever writing to
//! the same file. Deleting keeps a marker, so an old copy cannot come back.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

pub type Record = Map<String, Value>;
type Records = BTreeMap<String, Record>;

#[derive(Serialize, Deserialize)]
struct DeviceFile {
    version: u32,
    device: String,
    records: Vec<Record>,
}

pub struct Store {
    pub dir: PathBuf,
    pub device: String,
}

fn id_of(r: &Record) -> Option<&str> {
    r.get("id")?.as_str()
}

fn stamp(r: &Record) -> i64 {
    r.get("updatedAt").and_then(Value::as_i64).unwrap_or(0)
}

fn merge_into(all: &mut Records, records: impl IntoIterator<Item = Record>) {
    for r in records {
        let Some(id) = id_of(&r).map(str::to_owned) else { continue };
        match all.get(&id) {
            Some(old) if stamp(old) >= stamp(&r) => {}
            _ => {
                all.insert(id, r);
            }
        }
    }
}

fn read_file(path: &Path) -> Result<Vec<Record>, String> {
    let text = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let file: DeviceFile = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    Ok(file.records)
}

impl Store {
    fn own_path(&self) -> PathBuf {
        self.dir.join(format!("daymark-{}.json", self.device))
    }

    /// This laptop's own records. An unreadable file is an error, never treated
    /// as empty: the next write would otherwise replace it.
    fn read_own(&self) -> Result<Records, String> {
        let path = self.own_path();
        let mut own = Records::new();
        match fs::metadata(&path) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(own),
            Err(e) => return Err(format!("Can't open {}: {e}", path.display())),
            Ok(_) => {}
        }
        let records = read_file(&path)
            .map_err(|e| format!("Can't read {}, so nothing was saved: {e}", path.display()))?;
        merge_into(&mut own, records);
        Ok(own)
    }

    fn write_own(&self, own: Records) -> Result<(), String> {
        let fail = |e: std::io::Error| format!("Can't save to {}: {e}", self.dir.display());
        fs::create_dir_all(&self.dir).map_err(fail)?;
        let file = DeviceFile {
            version: 1,
            device: self.device.clone(),
            records: own.into_values().collect(),
        };
        let text = serde_json::to_string_pretty(&file).map_err(|e| e.to_string())?;
        // Write beside the file, then swap, so a crash can't leave half a file.
        let tmp = self.dir.join(format!(".daymark-{}.tmp", self.device));
        let mut f = fs::File::create(&tmp).map_err(fail)?;
        f.write_all(text.as_bytes()).map_err(fail)?;
        f.sync_all().map_err(fail)?;
        drop(f);
        fs::rename(&tmp, self.own_path()).map_err(fail)
    }

    fn read_merged(&self) -> (Records, Vec<String>) {
        let mut all = Records::new();
        let mut warnings = vec![];
        let entries = match fs::read_dir(&self.dir) {
            Ok(entries) => entries,
            Err(e) if e.kind() == ErrorKind::NotFound => return (all, warnings),
            Err(e) => {
                warnings.push(format!("Can't open {}: {e}", self.dir.display()));
                return (all, warnings);
            }
        };
        for path in entries.flatten().map(|e| e.path()) {
            let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
            if !name.starts_with("daymark-") || !name.ends_with(".json") {
                continue;
            }
            match read_file(&path) {
                Ok(records) => merge_into(&mut all, records),
                Err(e) => warnings.push(format!("Skipped {name}: {e}")),
            }
        }
        (all, warnings)
    }

    /// Everything from every laptop, without deleted records.
    pub fn read(&self) -> (Vec<Record>, Vec<String>) {
        let (all, warnings) = self.read_merged();
        let live = all
            .into_values()
            .filter(|r| r.get("deleted") != Some(&Value::Bool(true)))
            .collect();
        (live, warnings)
    }

    pub fn put(&self, records: Vec<Record>, now_ms: i64) -> Result<(), String> {
        let mut own = self.read_own()?;
        let (merged, _) = self.read_merged();
        for mut r in records {
            let id = id_of(&r).ok_or("Record has no id")?.to_owned();
            // Always newer than what it replaces, even if the other clock runs ahead.
            let at = merged.get(&id).map_or(now_ms, |old| now_ms.max(stamp(old) + 1));
            r.insert("updatedAt".into(), at.into());
            own.insert(id, r);
        }
        self.write_own(own)
    }

    pub fn delete(&self, id: &str, now_ms: i64) -> Result<(), String> {
        let mut r = Record::new();
        r.insert("id".into(), id.into());
        r.insert("deleted".into(), true.into());
        self.put(vec![r], now_ms)
    }

    /// Copy everything visible here into `target`. The old folder is untouched.
    pub fn copy_to(&self, target: &Store) -> Result<(), String> {
        let (all, warnings) = self.read_merged();
        if let Some(w) = warnings.first() {
            return Err(format!("Couldn't read all your data, so the folder wasn't changed. {w}"));
        }
        let mut own = target.read_own()?;
        merge_into(&mut own, all.into_values());
        target.write_own(own)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rec(v: Value) -> Record {
        v.as_object().unwrap().clone()
    }
    fn store(dir: &Path, device: &str) -> Store {
        Store { dir: dir.into(), device: device.into() }
    }

    #[test]
    fn both_laptops_see_each_other() {
        let d = tempfile::tempdir().unwrap();
        let (mac, win) = (store(d.path(), "mac"), store(d.path(), "win"));
        mac.put(vec![rec(json!({"id": "a", "n": 1}))], 10).unwrap();
        win.put(vec![rec(json!({"id": "b", "n": 2}))], 10).unwrap();
        assert_eq!(mac.read().0.len(), 2);
        assert_eq!(win.read().0.len(), 2);
    }

    #[test]
    fn newest_edit_wins_even_with_a_slow_clock() {
        let d = tempfile::tempdir().unwrap();
        let (mac, win) = (store(d.path(), "mac"), store(d.path(), "win"));
        mac.put(vec![rec(json!({"id": "a", "n": 1}))], 1000).unwrap();
        win.put(vec![rec(json!({"id": "a", "n": 2}))], 5).unwrap();
        let (all, _) = mac.read();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0]["n"], 2);
    }

    #[test]
    fn deleting_on_one_laptop_removes_it_on_both() {
        let d = tempfile::tempdir().unwrap();
        let (mac, win) = (store(d.path(), "mac"), store(d.path(), "win"));
        mac.put(vec![rec(json!({"id": "a"}))], 10).unwrap();
        win.delete("a", 20).unwrap();
        assert!(mac.read().0.is_empty());
    }

    #[test]
    fn damaged_file_is_reported_and_never_overwritten() {
        let d = tempfile::tempdir().unwrap();
        let mac = store(d.path(), "mac");
        fs::write(mac.own_path(), "{ half a fi").unwrap();
        assert_eq!(mac.read().1.len(), 1);
        assert!(mac.put(vec![rec(json!({"id": "a"}))], 10).is_err());
        assert_eq!(fs::read_to_string(mac.own_path()).unwrap(), "{ half a fi");
    }

    #[test]
    fn moving_folder_keeps_both_sides() {
        let (old, new) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        store(new.path(), "win").put(vec![rec(json!({"id": "w"}))], 1).unwrap();
        let mac = store(old.path(), "mac");
        mac.put(vec![rec(json!({"id": "m"}))], 1).unwrap();
        let moved = store(new.path(), "mac");
        mac.copy_to(&moved).unwrap();
        assert_eq!(moved.read().0.len(), 2);
        assert_eq!(mac.read().0.len(), 1);
    }
}
