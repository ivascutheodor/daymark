//! The work timer. It lives in Rust so it stays right while the window is
//! hidden. Time is added tick by tick: when the laptop sleeps the ticks stop,
//! and the gap is recognised and left out instead of being logged as work.

use crate::store::Record;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeMap;

/// A longer silence between ticks means the laptop was asleep.
const SLEEP_GAP_MS: i64 = 90_000;
/// Shorter runs are treated as an accidental click.
pub const MIN_SESSION_MS: i64 = 60_000;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Timer {
    pub area: String,
    pub goal: String,
    /// Set for a countdown under pressure, empty for an open-ended timer.
    pub duration_ms: Option<i64>,
    pub elapsed_ms: i64,
    pub running: bool,
    pub finished: bool,
    started_at: i64,
    last_tick: i64,
    /// Work per calendar day, so a session past midnight counts for both days.
    by_day: BTreeMap<String, i64>,
}

#[derive(PartialEq, Debug)]
pub enum Tick {
    Quiet,
    Slept,
    Finished,
}

impl Timer {
    pub fn new(area: String, goal: String, duration_ms: Option<i64>, now: i64) -> Self {
        Timer {
            area,
            goal,
            duration_ms,
            elapsed_ms: 0,
            running: true,
            finished: false,
            started_at: now,
            last_tick: now,
            by_day: BTreeMap::new(),
        }
    }

    pub fn tick(&mut self, now: i64, today: &str) -> Tick {
        let mut gap = (now - self.last_tick).max(0);
        self.last_tick = now;
        if !self.running {
            return Tick::Quiet;
        }
        if gap > SLEEP_GAP_MS {
            self.running = false;
            return Tick::Slept;
        }
        if let Some(d) = self.duration_ms {
            gap = gap.min(d - self.elapsed_ms);
        }
        self.elapsed_ms += gap;
        *self.by_day.entry(today.to_owned()).or_default() += gap;
        if self.duration_ms.is_some_and(|d| self.elapsed_ms >= d) {
            self.running = false;
            self.finished = true;
            return Tick::Finished;
        }
        Tick::Quiet
    }

    pub fn resume(&mut self, now: i64) {
        if !self.finished {
            self.last_tick = now;
            self.running = true;
        }
    }

    /// What the menu bar shows.
    pub fn label(&self) -> String {
        let time = match self.duration_ms {
            Some(d) => {
                let s = (d - self.elapsed_ms + 999) / 1000;
                format!("{:02}:{:02}", s / 60, s % 60)
            }
            None => {
                let m = self.elapsed_ms / 60_000;
                if m < 60 { format!("{m}m") } else { format!("{}h {:02}m", m / 60, m % 60) }
            }
        };
        let state = if self.finished {
            " done"
        } else if !self.running {
            " paused"
        } else {
            ""
        };
        format!("{} {time}{state}", self.area)
    }

    pub fn sessions(&self, done: Option<bool>) -> Vec<Record> {
        if self.elapsed_ms < MIN_SESSION_MS {
            return vec![];
        }
        let last = self.by_day.keys().next_back();
        self.by_day
            .iter()
            .filter(|(_, ms)| **ms >= 1000)
            .map(|(day, ms)| {
                let mut r = json!({
                    "id": format!("session-{}-{day}", self.started_at),
                    "kind": "session",
                    "date": day,
                    "seconds": ms / 1000,
                    "area": self.area,
                });
                if let Some(d) = self.duration_ms {
                    // Only the last part of a split session counts as the attempt.
                    if Some(day) == last {
                        r["pressure"] = json!({"minutes": d / 60_000, "goal": self.goal, "done": done});
                    }
                }
                r.as_object().unwrap().clone()
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn timer(duration: Option<i64>) -> Timer {
        Timer::new("Maths".into(), "".into(), duration, 0)
    }
    fn run(t: &mut Timer, from_s: i64, to_s: i64, day: &str) -> Tick {
        let mut last = Tick::Quiet;
        for s in from_s + 1..=to_s {
            last = t.tick(s * 1000, day);
            if last != Tick::Quiet {
                break;
            }
        }
        last
    }

    #[test]
    fn sleep_is_not_counted_as_work() {
        let mut t = timer(None);
        run(&mut t, 0, 600, "2027-01-01");
        assert_eq!(t.tick(8 * 3_600_000, "2027-01-01"), Tick::Slept);
        assert_eq!(t.elapsed_ms, 600_000);
        assert!(!t.running);
    }

    #[test]
    fn paused_time_is_not_counted() {
        let mut t = timer(None);
        run(&mut t, 0, 100, "d");
        t.running = false;
        run(&mut t, 100, 160, "d");
        t.resume(170_000);
        run(&mut t, 170, 200, "d");
        assert_eq!(t.elapsed_ms, 130_000);
    }

    #[test]
    fn countdown_stops_exactly_at_the_end() {
        let mut t = timer(Some(120_500));
        assert_eq!(run(&mut t, 0, 500, "d"), Tick::Finished);
        assert_eq!(t.elapsed_ms, 120_500);
        t.resume(600_000);
        assert!(!t.running);
    }

    #[test]
    fn midnight_splits_the_session() {
        let mut t = timer(None);
        run(&mut t, 0, 100, "2027-01-01");
        run(&mut t, 100, 300, "2027-01-02");
        let s = t.sessions(None);
        assert_eq!((s[0]["seconds"].as_i64(), s[1]["seconds"].as_i64()), (Some(100), Some(200)));
        assert_ne!(s[0]["id"], s[1]["id"]);
    }

    #[test]
    fn accidental_clicks_are_not_saved() {
        let mut t = timer(None);
        run(&mut t, 0, 20, "d");
        assert!(t.sessions(None).is_empty());
    }

    #[test]
    fn labels() {
        let mut t = timer(Some(1_500_000));
        assert_eq!(t.label(), "Maths 25:00");
        t.duration_ms = None;
        t.elapsed_ms = 72 * 60_000;
        assert_eq!(t.label(), "Maths 1h 12m");
    }
}
