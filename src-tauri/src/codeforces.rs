//! Reads a public Codeforces profile. No login is involved.

use crate::store::Record;
use chrono::{Local, TimeZone};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::time::Duration;

fn day(seconds: i64) -> String {
    Local
        .timestamp_opt(seconds, 0)
        .single()
        .map(|t| t.format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

fn call(agent: &ureq::Agent, method: &str, handle: &str) -> Result<Value, String> {
    let param = if method == "user.info" { "handles" } else { "handle" };
    let url = format!("https://codeforces.com/api/{method}?{param}={handle}");
    let offline = |e: ureq::Error| format!("Couldn't reach Codeforces: {e}");
    let mut res = agent.get(&url).call().map_err(offline)?;
    let body: Value = res
        .body_mut()
        .with_config()
        .limit(100 * 1024 * 1024)
        .read_json()
        .map_err(|_| "Codeforces isn't answering properly right now. Try again later.".to_string())?;
    if body["status"] == "OK" {
        return Ok(body["result"].clone());
    }
    let comment = body["comment"].as_str().unwrap_or("unknown error");
    if comment.contains("not found") {
        return Err(format!("Codeforces has no user called {handle}."));
    }
    Err(format!("Codeforces said: {comment}"))
}

/// First accepted submission per problem, as day -> count.
fn solved_by_day(submissions: &Value) -> BTreeMap<String, u32> {
    let mut first: BTreeMap<String, i64> = BTreeMap::new();
    for s in submissions.as_array().into_iter().flatten() {
        if s["verdict"] != "OK" {
            continue;
        }
        let p = &s["problem"];
        let key = format!("{}/{}/{}", p["contestId"], p["problemsetName"], p["index"]);
        let at = s["creationTimeSeconds"].as_i64().unwrap_or(0);
        first.entry(key).and_modify(|t| *t = at.min(*t)).or_insert(at);
    }
    let mut days = BTreeMap::new();
    for at in first.into_values() {
        *days.entry(day(at)).or_default() += 1;
    }
    days
}

pub fn fetch(handle: &str) -> Result<Record, String> {
    let ok = (3..=24).contains(&handle.len())
        && handle.chars().all(|c| c.is_ascii_alphanumeric() || "_-.".contains(c));
    if !ok {
        return Err("That doesn't look like a Codeforces handle.".into());
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(30)))
        .http_status_as_error(false)
        .build()
        .into();
    let info = call(&agent, "user.info", handle)?;
    let ratings = call(&agent, "user.rating", handle)?;
    let submissions = call(&agent, "user.status", handle)?;
    let history: Vec<Value> = ratings
        .as_array()
        .into_iter()
        .flatten()
        .map(|r| {
            json!({
                "date": day(r["ratingUpdateTimeSeconds"].as_i64().unwrap_or(0)),
                "rating": r["newRating"],
                "contest": r["contestName"],
            })
        })
        .collect();
    let record = json!({
        "id": "codeforces",
        "kind": "codeforces",
        "handle": info[0]["handle"].as_str().unwrap_or(handle),
        "history": history,
        "solvedByDay": solved_by_day(&submissions),
        "syncedAt": chrono::Utc::now().timestamp_millis(),
    });
    Ok(record.as_object().unwrap().clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_problem_counts_once_on_its_first_solve() {
        let sub = |id: i64, ix: &str, verdict: &str, at: i64| {
            json!({"verdict": verdict, "creationTimeSeconds": at, "problem": {"contestId": id, "index": ix}})
        };
        let d = 86_400;
        let days = solved_by_day(&json!([
            sub(1, "A", "OK", 20 * d),
            sub(1, "A", "OK", 10 * d),
            sub(1, "B", "WRONG_ANSWER", 10 * d),
            sub(2, "A", "OK", 10 * d),
        ]));
        assert_eq!(days.values().sum::<u32>(), 2);
        assert_eq!(days.len(), 1);
    }

    #[test]
    fn rejects_handles_that_could_change_the_request() {
        assert!(fetch("a&b=c").is_err());
        assert!(fetch("").is_err());
    }

    /// Needs the internet: `cargo test -- --ignored`
    #[test]
    #[ignore]
    fn live_profile() {
        let r = fetch("tourist").unwrap();
        assert!(r["history"].as_array().unwrap().len() > 100);
        assert!(fetch("no_such_user_zz_q9").unwrap_err().contains("no user"));
    }
}
