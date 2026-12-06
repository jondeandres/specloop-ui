//! Sidecar supervisor (design.md → Rust backend → Sidecar supervisor; ADR-008).
//!
//! Owns the single agent-sidecar child process: spawns it with the resolved
//! `node` path (tool resolver, task 011), reads its stdout as JSON lines
//! ([`protocol::Envelope`]), delivers each decoded message to a callback, and
//! restarts the child when it exits. A sidecar that never starts (a missing
//! `node`) surfaces as a connection-level `error` message, not a panic.
//!
//! The supervisor is deliberately decoupled from Tauri: it takes a
//! [`SpawnConfig`] (program + args) so tests drive it with the **fake sidecar**
//! (`node sidecar/fake/index.js <scenario>`), and an `on_event` callback so the
//! caller (lib.rs, a later task) forwards decoded messages to the frontend via
//! `app.emit`. Routing-by-session is the caller's job — it inspects
//! `Envelope::session`; the supervisor guarantees every line the child emits is
//! decoded and delivered in order, and that a crash produces a restart plus one
//! error event.

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use crate::protocol::{Envelope, ErrorPayload, Message, PROTOCOL_VERSION};

/// How to spawn the sidecar: the program (the resolved `node` path) and its
/// args (the sidecar entry script, then any extra args — a scenario file for
/// the fake sidecar).
#[derive(Debug, Clone)]
pub struct SpawnConfig {
    pub program: String,
    pub args: Vec<String>,
}

impl SpawnConfig {
    pub fn new(program: impl Into<String>, args: Vec<String>) -> Self {
        SpawnConfig {
            program: program.into(),
            args,
        }
    }
}

/// What the supervisor hands the caller for each line from the sidecar: either a
/// decoded protocol message, or a lifecycle signal the caller turns into a
/// frontend event. `Exited`/`Restarted` let the UI show the sidecar's health.
#[derive(Debug, Clone, PartialEq)]
pub enum SupervisorEvent {
    /// A protocol message decoded from the sidecar's stdout.
    Message(Envelope),
    /// The sidecar process exited (crash or clean). Carries the restart count so
    /// far so the caller can stop restarting after too many failures, and the
    /// dead process's id (ADR-014: a `files/loop.pid` naming it is stale).
    Exited { restarts: usize, pid: Option<u32> },
}

/// Max consecutive restarts before the supervisor gives up and emits a fatal
/// error instead of respawning. Guards against a crash-loop (e.g. a sidecar that
/// dies on startup every time) pinning a CPU.
const MAX_RESTARTS: usize = 5;

/// A running supervisor. Holds the child's stdin for sending host→sidecar
/// messages and the reader/monitor threads; dropping it stops the sidecar.
pub struct Supervisor {
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    /// Signals the monitor loop to stop respawning when the supervisor is
    /// dropped. Shared with the monitor thread.
    stopping: Arc<Mutex<bool>>,
    child: Arc<Mutex<Option<Child>>>,
    monitor: Option<JoinHandle<()>>,
}

impl Supervisor {
    /// Start the sidecar and begin reading its stdout. `on_event` is called for
    /// every decoded message and lifecycle event, in order, from a reader
    /// thread. The sidecar is respawned on exit up to [`MAX_RESTARTS`] times;
    /// each respawn re-runs `spawn`. A spawn failure (bad `node` path) is
    /// reported through `on_event` as a connection-level error, then the
    /// monitor stops.
    pub fn start<F>(config: SpawnConfig, on_event: F) -> Self
    where
        F: Fn(SupervisorEvent) + Send + 'static,
    {
        let stdin = Arc::new(Mutex::new(None));
        let stopping = Arc::new(Mutex::new(false));
        let child = Arc::new(Mutex::new(None));

        let monitor = {
            let stdin = Arc::clone(&stdin);
            let stopping = Arc::clone(&stopping);
            let child = Arc::clone(&child);
            std::thread::spawn(move || {
                run_monitor(config, on_event, stdin, stopping, child);
            })
        };

        Supervisor {
            stdin,
            stopping,
            child,
            monitor: Some(monitor),
        }
    }

    /// Send a host→sidecar message. Returns an error string if the sidecar is
    /// not currently up (between restarts, or after giving up).
    pub fn send(&self, env: &Envelope) -> Result<(), String> {
        let line = env.to_line().map_err(|e| e.to_string())?;
        let mut guard = self.stdin.lock().map_err(|e| e.to_string())?;
        let stdin = guard.as_mut().ok_or("sidecar is not running")?;
        stdin
            .write_all(line.as_bytes())
            .and_then(|_| stdin.write_all(b"\n"))
            .and_then(|_| stdin.flush())
            .map_err(|e| e.to_string())
    }
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        // Tell the monitor to stop respawning, kill the child so its stdout
        // closes (unblocking the reader), then join the monitor.
        if let Ok(mut s) = self.stopping.lock() {
            *s = true;
        }
        if let Ok(mut c) = self.child.lock() {
            if let Some(child) = c.as_mut() {
                let _ = child.kill();
            }
        }
        if let Some(handle) = self.monitor.take() {
            let _ = handle.join();
        }
    }
}

/// The monitor loop: (re)spawn the sidecar, pump its stdout to `on_event`, and
/// on exit either respawn (up to [`MAX_RESTARTS`]) or stop. Runs on its own
/// thread for the supervisor's lifetime.
fn run_monitor<F>(
    config: SpawnConfig,
    on_event: F,
    stdin_slot: Arc<Mutex<Option<ChildStdin>>>,
    stopping: Arc<Mutex<bool>>,
    child_slot: Arc<Mutex<Option<Child>>>,
) where
    F: Fn(SupervisorEvent) + Send + 'static,
{
    let mut restarts = 0usize;
    loop {
        if *stopping.lock().unwrap() {
            return;
        }

        let mut child = match spawn(&config) {
            Ok(c) => c,
            Err(message) => {
                // The sidecar never started (e.g. a bad `node` path): a
                // connection-level error, not a crash. Stop — respawning would
                // hit the same failure.
                on_event(SupervisorEvent::Message(connection_error(message)));
                return;
            }
        };

        // Hand the child's stdin to the supervisor and keep the Child so Drop
        // can kill it.
        if let Some(si) = child.stdin.take() {
            *stdin_slot.lock().unwrap() = Some(si);
        }
        let stdout = child.stdout.take();
        let pid = Some(child.id());
        *child_slot.lock().unwrap() = Some(child);

        // Pump stdout lines → decoded messages until the pipe closes (the child
        // exited or was killed).
        if let Some(stdout) = stdout {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                let line = match line {
                    Ok(l) => l,
                    Err(_) => break, // pipe broke: treat as exit
                };
                if line.trim().is_empty() {
                    continue;
                }
                match Envelope::from_line(&line) {
                    Ok(env) => on_event(SupervisorEvent::Message(env)),
                    Err(e) => on_event(SupervisorEvent::Message(connection_error(format!(
                        "sidecar sent an unreadable line: {e}"
                    )))),
                }
            }
        }

        // The child's stdout closed. Reap it and clear the shared slots.
        *stdin_slot.lock().unwrap() = None;
        if let Some(mut c) = child_slot.lock().unwrap().take() {
            let _ = c.wait();
        }

        // Deliberate shutdown (Drop): do not restart.
        if *stopping.lock().unwrap() {
            return;
        }

        restarts += 1;
        on_event(SupervisorEvent::Exited { restarts, pid });
        if restarts >= MAX_RESTARTS {
            on_event(SupervisorEvent::Message(connection_error(format!(
                "sidecar crashed {restarts} times; giving up"
            ))));
            return;
        }
        // Loop: respawn.
    }
}

/// Spawn the sidecar process with piped stdio. A spawn failure (the program
/// path does not exist / is not executable) becomes an `Err(message)` the
/// monitor turns into a connection-level error.
fn spawn(config: &SpawnConfig) -> Result<Child, String> {
    Command::new(&config.program)
        .args(&config.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("could not start the agent sidecar ({}): {e}", config.program))
}

/// A sessionless (connection-level) error envelope carrying `message`.
fn connection_error(message: impl Into<String>) -> Envelope {
    Envelope {
        v: PROTOCOL_VERSION,
        id: "sidecar".to_string(),
        session: None,
        message: Message::Error(ErrorPayload {
            message: message.into(),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{ChatPayload, Message};
    use std::path::PathBuf;
    use std::time::Duration;

    /// A simple session router used by the tests: collect decoded messages per
    /// session id so a test can assert "reply X was routed to session Y".
    /// Connection-level messages (no session) go under [`NO_SESSION`]. The real
    /// app (a later task) forwards messages to the frontend directly from the
    /// `on_event` callback; this is only the test sink.
    #[derive(Debug, Default)]
    struct Router {
        inner: Arc<Mutex<Vec<Envelope>>>,
    }

    /// Bucket key for connection-level (sessionless) messages in [`Router`].
    const NO_SESSION: &str = "";

    impl Router {
        fn new() -> Self {
            Router {
                inner: Arc::new(Mutex::new(Vec::new())),
            }
        }

        /// A clone that shares the same backing store — hand this to
        /// [`Supervisor::start`]'s callback.
        fn handle(&self) -> RouterHandle {
            RouterHandle {
                inner: Arc::clone(&self.inner),
            }
        }

        /// All envelopes routed to `session` (or [`NO_SESSION`] for
        /// sessionless), in arrival order.
        fn for_session(&self, session: &str) -> Vec<Envelope> {
            self.inner
                .lock()
                .unwrap()
                .iter()
                .filter(|e| e.session.as_deref().unwrap_or(NO_SESSION) == session)
                .cloned()
                .collect()
        }

        /// Every envelope seen, in order.
        fn all(&self) -> Vec<Envelope> {
            self.inner.lock().unwrap().clone()
        }
    }

    /// The callback side of a [`Router`]: records each decoded message.
    #[derive(Clone)]
    struct RouterHandle {
        inner: Arc<Mutex<Vec<Envelope>>>,
    }

    impl RouterHandle {
        fn record(&self, event: SupervisorEvent) {
            if let SupervisorEvent::Message(env) = event {
                self.inner.lock().unwrap().push(env);
            }
        }
    }

    /// Block until the router has at least `count` envelopes or `timeout`
    /// elapses. Returns whether the count was reached — lets a test wait on the
    /// async reader thread without a fixed sleep.
    fn wait_for(router: &Router, count: usize, timeout: Duration) -> bool {
        let start = std::time::Instant::now();
        while start.elapsed() < timeout {
            if router.all().len() >= count {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        router.all().len() >= count
    }

    /// Absolute path to the fake sidecar entry script (`sidecar/fake/index.js`).
    fn fake_sidecar() -> String {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("sidecar")
            .join("fake")
            .join("index.js")
            .to_string_lossy()
            .into_owned()
    }

    /// Absolute path to a scenario fixture (`tests/fixtures/sidecar/<name>`).
    fn scenario(name: &str) -> String {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("sidecar")
            .join(name)
            .to_string_lossy()
            .into_owned()
    }

    /// Absolute path to the `node` binary, resolved by scanning `PATH` once.
    /// We resolve to an absolute path (rather than spawning the bare name
    /// `node`) so a concurrent test that transiently rewrites the process `PATH`
    /// — `tools::tests` does, to prove a minimal-PATH resolve — cannot make our
    /// spawn fail with ENOENT. The real app passes an absolute path from the
    /// tool resolver (task 011) for the same reason.
    fn node_path() -> String {
        use std::sync::OnceLock;
        static NODE: OnceLock<String> = OnceLock::new();
        NODE.get_or_init(|| {
            // Retry so a transient minimal PATH (set by a concurrent
            // tools::tests case) cannot poison the cached value: we only cache a
            // real absolute path, falling back to the bare name after a bounded
            // wait if `node` genuinely is not installed.
            for _ in 0..50 {
                let path = std::env::var("PATH").unwrap_or_default();
                for dir in std::env::split_paths(&path) {
                    let candidate = dir.join("node");
                    if candidate.is_file() {
                        return candidate.to_string_lossy().into_owned();
                    }
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            "node".to_string()
        })
        .clone()
    }

    /// Spawn config that runs the fake sidecar with `scenario_name` under the
    /// resolved absolute `node` path. The real app uses the tool resolver (011).
    fn fake_config(scenario_name: &str) -> SpawnConfig {
        SpawnConfig::new(node_path(), vec![fake_sidecar(), scenario(scenario_name)])
    }

    /// AC: the supervisor starts the fake sidecar, round-trips a message and
    /// routes replies by session id.
    #[test]
    fn round_trips_a_message_and_routes_by_session() {
        let router = Router::new();
        let handle = router.handle();
        let sup = Supervisor::start(fake_config("round-trip.jsonl"), move |e| handle.record(e));

        // The sidecar announces itself (sessionless `ready`) first.
        assert!(wait_for(&router, 1, Duration::from_secs(10)), "no ready message");
        let ready = &router.for_session(NO_SESSION)[0];
        assert!(matches!(ready.message, Message::Ready(_)), "first message is ready");

        // Send a chat to session "plan"; the fake replies on the same session.
        sup.send(&Envelope::new(
            "req-1",
            Some("plan".to_string()),
            Message::Chat(ChatPayload { text: "ping".to_string(), ..Default::default() }),
        ))
        .unwrap();

        assert!(
            wait_for(&router, 2, Duration::from_secs(10)),
            "no reply to the chat"
        );
        let plan = router.for_session("plan");
        assert_eq!(plan.len(), 1, "reply must route to session 'plan'");
        match &plan[0].message {
            Message::ChatDelta(p) => assert_eq!(p.text, "pong"),
            other => panic!("expected chat_delta, got {other:?}"),
        }
        assert_eq!(plan[0].id, "req-1", "reply echoes the request id");
        // Nothing leaked onto another session.
        assert!(router.for_session("unblock").is_empty());
    }

    /// AC: killing the sidecar triggers a restart and an error event.
    #[test]
    fn a_crash_restarts_and_reports_an_error() {
        let router = Router::new();
        let handle = router.handle();
        let errors = Arc::new(Mutex::new(Vec::<String>::new()));
        let exits = Arc::new(Mutex::new(0usize));
        let errors_cb = Arc::clone(&errors);
        let exits_cb = Arc::clone(&exits);
        // `crash.jsonl` emits `ready` then exits(1); the supervisor respawns it
        // until it gives up after MAX_RESTARTS, then emits a fatal error.
        let _sup = Supervisor::start(fake_config("crash.jsonl"), move |e| {
            match &e {
                SupervisorEvent::Exited { .. } => *exits_cb.lock().unwrap() += 1,
                SupervisorEvent::Message(env) => {
                    if let Message::Error(p) = &env.message {
                        errors_cb.lock().unwrap().push(p.message.clone());
                    }
                }
            }
            handle.record(e);
        });

        // Wait for the restart loop to run to its give-up point.
        let start = std::time::Instant::now();
        while start.elapsed() < Duration::from_secs(15) {
            if !errors.lock().unwrap().is_empty() {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }

        assert!(*exits.lock().unwrap() >= 1, "crash must produce a restart (Exited event)");
        let errs = errors.lock().unwrap();
        assert!(
            errs.iter().any(|m| m.contains("giving up")),
            "a repeated crash must surface an error event, got: {errs:?}"
        );
        // Each crash still delivered the sidecar's `ready` before dying.
        assert!(
            router.for_session(NO_SESSION).iter().any(|e| matches!(e.message, Message::Ready(_))),
            "ready should still be read before each crash"
        );
    }

    /// AC: a missing node (resolver error) produces a clear error event, not a
    /// crash. We simulate it with a program path that cannot be spawned.
    #[test]
    fn a_missing_node_is_a_clear_error_not_a_panic() {
        let router = Router::new();
        let handle = router.handle();
        let _sup = Supervisor::start(
            SpawnConfig::new("/nonexistent/node", vec![fake_sidecar()]),
            move |e| handle.record(e),
        );

        assert!(wait_for(&router, 1, Duration::from_secs(10)), "no error event");
        let errs = router.for_session(NO_SESSION);
        assert_eq!(errs.len(), 1, "exactly one connection-level error");
        match &errs[0].message {
            Message::Error(p) => {
                assert!(
                    p.message.contains("could not start the agent sidecar"),
                    "error should explain the sidecar failed to start, got: {}",
                    p.message
                );
            }
            other => panic!("expected an error message, got {other:?}"),
        }
    }
}
