//! Sidecar crash recovery (ADR-014).
//!
//! The supervisor restarts a crashed sidecar, but the runs, unblock sessions and
//! plan turns it was driving are gone with it. [`Sessions`] tracks what is in
//! flight per project (fed from the sidecar's messages and the chat command), and
//! [`Sessions::on_sidecar_exit`] turns a crash into its consequences: every
//! active run ends with an error naming its last iteration log, the run's
//! orphaned `claude` process tree is killed, a `files/loop.pid` still naming the
//! dead sidecar is removed, and every in-flight plan turn fails. Nothing is
//! resumed automatically; the user presses Resume.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Mutex;

/// The reason a run ends with when the sidecar crashes under it.
pub const CRASH_REASON: &str = "Agent process crashed";

/// What is known about a project's active run (or unblock session).
#[derive(Debug, Default, Clone, PartialEq)]
struct ActiveRun {
    /// The current iteration's log (workspace-relative), once reported.
    log_path: Option<String>,
    /// The current iteration's `claude` process, once reported.
    claude_pid: Option<u32>,
}

/// What a sidecar crash means for the frontend.
#[derive(Debug, Default, PartialEq)]
pub struct CrashOutcome {
    /// `(project, reason)` for each run that was active.
    pub ended_runs: Vec<(String, String)>,
    /// Projects whose plan turn was in flight.
    pub failed_chats: Vec<String>,
}

/// The runs and plan turns in flight, per project path. Shared between the
/// commands and the supervisor callback.
#[derive(Debug, Default)]
pub struct Sessions {
    runs: Mutex<HashMap<String, ActiveRun>>,
    chats: Mutex<HashSet<String>>,
}

impl Sessions {
    /// A run or unblock session started for `project`.
    pub fn run_started(&self, project: &str) {
        if let Ok(mut runs) = self.runs.lock() {
            runs.insert(project.to_string(), ActiveRun::default());
        }
    }

    /// The run's current iteration runs `claude` as `pid`, logging to `log_path`.
    pub fn claude_process(&self, project: &str, pid: Option<u32>, log_path: &str) {
        // Only an active run: a late report after `run_ended` is ignored.
        if let Some(run) = self.runs.lock().ok().as_mut().and_then(|m| m.get_mut(project)) {
            run.claude_pid = pid;
            run.log_path = Some(log_path.to_string());
        }
    }

    /// The run for `project` ended normally.
    pub fn run_ended(&self, project: &str) {
        if let Ok(mut runs) = self.runs.lock() {
            runs.remove(project);
        }
    }

    /// A plan turn was sent for `project`.
    pub fn chat_started(&self, project: &str) {
        if let Ok(mut chats) = self.chats.lock() {
            chats.insert(project.to_string());
        }
    }

    /// The plan turn for `project` finished (done or error).
    pub fn chat_ended(&self, project: &str) {
        if let Ok(mut chats) = self.chats.lock() {
            chats.remove(project);
        }
    }

    /// The sidecar (process `sidecar_pid`) exited. Ends every active run with
    /// the crash reason, kills each run's `claude` process tree with `kill_tree`,
    /// removes a `files/loop.pid` that still names the dead sidecar, and fails
    /// every in-flight plan turn. Clears the tracked state.
    pub fn on_sidecar_exit(&self, sidecar_pid: Option<u32>, kill_tree: &dyn Fn(u32)) -> CrashOutcome {
        let runs: Vec<(String, ActiveRun)> = self
            .runs
            .lock()
            .map(|mut m| m.drain().collect())
            .unwrap_or_default();
        let mut outcome = CrashOutcome::default();
        for (project, run) in runs {
            if let Some(pid) = run.claude_pid {
                kill_tree(pid);
            }
            if let Some(dead) = sidecar_pid {
                remove_stale_lock(&project, dead);
            }
            let reason = match run.log_path {
                Some(log) => format!("{CRASH_REASON} — see {log}"),
                None => CRASH_REASON.to_string(),
            };
            outcome.ended_runs.push((project, reason));
        }
        outcome.failed_chats = self
            .chats
            .lock()
            .map(|mut s| s.drain().collect())
            .unwrap_or_default();
        outcome.ended_runs.sort();
        outcome.failed_chats.sort();
        outcome
    }
}

/// Remove `<project>/files/loop.pid` if it names `dead_pid` (the crashed
/// sidecar held the lock). A lock held by anything else is left alone.
fn remove_stale_lock(project: &str, dead_pid: u32) {
    let pid_file = Path::new(project).join("files").join("loop.pid");
    let held_by_dead = std::fs::read_to_string(&pid_file)
        .ok()
        .and_then(|raw| raw.trim().parse::<u32>().ok())
        == Some(dead_pid);
    if held_by_dead {
        let _ = std::fs::remove_file(&pid_file);
    }
}

/// Kill `pid` and all its descendants: collect the tree first (killing the
/// parent would re-parent its children), SIGTERM every process, then SIGKILL
/// whatever is still alive two seconds later.
#[cfg(unix)]
pub fn kill_process_tree(pid: u32) {
    let mut tree = vec![pid];
    let mut i = 0;
    while i < tree.len() {
        tree.extend(child_pids(tree[i]));
        i += 1;
    }
    signal(&tree, "-TERM");
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(2));
        signal(&tree, "-KILL");
    });
}

#[cfg(not(unix))]
pub fn kill_process_tree(_pid: u32) {}

/// The direct children of `pid` (`pgrep -P`).
#[cfg(unix)]
fn child_pids(pid: u32) -> Vec<u32> {
    std::process::Command::new("pgrep")
        .args(["-P", &pid.to_string()])
        .output()
        .map(|out| {
            String::from_utf8_lossy(&out.stdout)
                .lines()
                .filter_map(|l| l.trim().parse().ok())
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(unix)]
fn signal(pids: &[u32], sig: &str) {
    let mut cmd = std::process::Command::new("kill");
    cmd.arg(sig);
    for pid in pids {
        cmd.arg(pid.to_string());
    }
    let _ = cmd
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn temp_workspace(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("specloop-crash-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("files")).unwrap();
        dir
    }

    /// AC: the orphaned claude process of the run is terminated (injected killer).
    #[test]
    fn crash_kills_the_runs_claude_process_and_ends_it_with_the_log() {
        let sessions = Sessions::default();
        sessions.run_started("/ws/a");
        sessions.claude_process("/ws/a", Some(4242), "files/logs/20261206-101000-iter1.jsonl");
        let killed = RefCell::new(Vec::new());

        let outcome = sessions.on_sidecar_exit(None, &|pid| killed.borrow_mut().push(pid));

        assert_eq!(*killed.borrow(), vec![4242]);
        assert_eq!(
            outcome.ended_runs,
            vec![(
                "/ws/a".to_string(),
                "Agent process crashed — see files/logs/20261206-101000-iter1.jsonl".to_string()
            )]
        );
        // State is cleared: a second exit has nothing to end.
        assert_eq!(sessions.on_sidecar_exit(None, &|_| {}), CrashOutcome::default());
    }

    #[test]
    fn crash_without_a_reported_process_still_ends_the_run() {
        let sessions = Sessions::default();
        sessions.run_started("/ws/b");
        let killed = RefCell::new(Vec::new());
        let outcome = sessions.on_sidecar_exit(None, &|pid| killed.borrow_mut().push(pid));
        assert!(killed.borrow().is_empty());
        assert_eq!(outcome.ended_runs, vec![("/ws/b".to_string(), CRASH_REASON.to_string())]);
    }

    #[test]
    fn crash_ignores_runs_that_already_ended_and_fails_in_flight_chats() {
        let sessions = Sessions::default();
        sessions.run_started("/ws/done");
        sessions.claude_process("/ws/done", Some(1), "x.jsonl");
        sessions.run_ended("/ws/done");
        sessions.chat_started("/ws/chat");
        sessions.chat_started("/ws/finished");
        sessions.chat_ended("/ws/finished");
        let killed = RefCell::new(Vec::new());

        let outcome = sessions.on_sidecar_exit(Some(7), &|pid| killed.borrow_mut().push(pid));

        assert!(killed.borrow().is_empty(), "an ended run's process is not killed");
        assert!(outcome.ended_runs.is_empty());
        assert_eq!(outcome.failed_chats, vec!["/ws/chat".to_string()]);
    }

    #[test]
    fn crash_removes_a_lock_naming_the_dead_sidecar_only() {
        let held = temp_workspace("held");
        let other = temp_workspace("other");
        std::fs::write(held.join("files/loop.pid"), "5151\n").unwrap();
        std::fs::write(other.join("files/loop.pid"), "6262").unwrap();
        let sessions = Sessions::default();
        sessions.run_started(&held.to_string_lossy());
        sessions.run_started(&other.to_string_lossy());

        sessions.on_sidecar_exit(Some(5151), &|_| {});

        assert!(!held.join("files/loop.pid").exists(), "the dead sidecar's lock is removed");
        assert!(other.join("files/loop.pid").exists(), "another process's lock is kept");
        std::fs::remove_dir_all(&held).ok();
        std::fs::remove_dir_all(&other).ok();
    }

    /// The real killer terminates a process and its children.
    #[cfg(unix)]
    #[test]
    fn crash_kill_process_tree_terminates_a_parent_and_its_child() {
        let mut parent = std::process::Command::new("sh")
            .args(["-c", "sleep 30 & wait"])
            .spawn()
            .unwrap();
        let pid = parent.id();
        // Wait for the child `sleep` to appear.
        let mut child = Vec::new();
        for _ in 0..100 {
            child = child_pids(pid);
            if !child.is_empty() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(!child.is_empty(), "sh should have a sleep child");

        kill_process_tree(pid);

        let status = parent.wait().unwrap();
        assert!(!status.success(), "the parent was signalled");
        let alive = |p: u32| {
            std::process::Command::new("kill")
                .args(["-0", &p.to_string()])
                .stderr(std::process::Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false)
        };
        let mut gone = false;
        for _ in 0..150 {
            if !alive(child[0]) {
                gone = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(gone, "the child sleep was terminated too");
    }
}
