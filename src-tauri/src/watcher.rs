//! Filesystem watcher (design.md → Rust backend → FS watcher; R11).
//!
//! The workspace files are the source of truth; the app reflects them. This
//! module watches a project's `docs/`, `tasks/` and `files/.loop-signal` with the
//! `notify` crate, debounces bursts of raw events (editors and the loop touch
//! several files at once), and fires a single callback per quiet window so the
//! frontend can refetch the affected views within R11's 2 s budget.
//!
//! A [`WorkspaceWatcher`] owns the `notify` watcher and a debounce thread; both
//! stop when it is dropped, which is how watches are released when a project is
//! closed or removed.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};

/// Quiet window after the last raw event before the callback fires (design.md
/// says ~200 ms). Small enough to stay well inside R11's 2 s, large enough to
/// collapse an editor's save burst (write + rename + chmod) into one refetch.
const DEBOUNCE: Duration = Duration::from_millis(200);

/// A running watch over one workspace. Dropping it stops the `notify` watcher and
/// joins the debounce thread, releasing the watch.
pub struct WorkspaceWatcher {
    // `Option` so `Drop` can drop the watcher *first* — closing the event channel
    // so the debounce thread's blocking `recv()` returns — before joining it.
    watcher: Option<RecommendedWatcher>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl WorkspaceWatcher {
    /// Start watching the workspace at `root`. `on_change` is called (on the
    /// debounce thread) once per quiet window whenever a watched path changes.
    ///
    /// Only the paths that exist are watched; a workspace without a `files/`
    /// directory yet is fine (the loop creates it later and the directory watch
    /// is re-established on the next `start`). An error is returned only if no
    /// watchable path could be registered at all.
    pub fn start<F>(root: &Path, on_change: F) -> notify::Result<Self>
    where
        F: Fn() + Send + 'static,
    {
        let (tx, rx) = channel::<()>();

        let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
            // Any successful event is a signal; the debounce thread decides when
            // to fire. Errors are dropped — a watch error must not crash the app,
            // and the next real change still triggers a refetch.
            if res.is_ok() {
                // Receiver gone only when the watcher is being torn down.
                let _ = tx.send(());
            }
        })?;

        let targets = watch_targets(root);
        let mut watched = 0;
        for (path, mode) in &targets {
            if watcher.watch(path, *mode).is_ok() {
                watched += 1;
            }
        }
        if watched == 0 {
            return Err(notify::Error::generic(&format!(
                "no watchable paths under {}",
                root.display()
            )));
        }

        let stop = Arc::new(AtomicBool::new(false));
        let thread = {
            let stop = Arc::clone(&stop);
            std::thread::spawn(move || debounce_loop(rx, stop, on_change))
        };

        Ok(WorkspaceWatcher {
            watcher: Some(watcher),
            stop,
            thread: Some(thread),
        })
    }
}

impl Drop for WorkspaceWatcher {
    fn drop(&mut self) {
        // Order matters: set the stop flag, drop the watcher so the event channel
        // closes (waking the debounce thread's blocking `recv`), then join. If we
        // joined before dropping the watcher, a thread blocked in `recv()` with no
        // pending events would never wake — a deadlock.
        self.stop.store(true, Ordering::SeqCst);
        self.watcher.take(); // release the FS watch, close the channel
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// One FS watcher per registered project, keyed by workspace path (ADR-006).
///
/// Checkpoint 008 moved the watch lifecycle off the open project's view and onto
/// the registry: every registered project is watched for the app's lifetime so
/// the project list's status lines stay live (R11) and projects waiting on the
/// user can be flagged there (R9). The supervisor starts the whole set at launch
/// and reconciles it as projects are added and removed.
///
/// A path whose folder cannot be watched (it was deleted, or was never a real
/// workspace) is simply skipped — the list still shows it with an explanatory
/// status from the registry; the missing watch is not an error.
#[derive(Default)]
pub struct WatcherSet {
    watchers: HashMap<String, WorkspaceWatcher>,
}

impl WatcherSet {
    pub fn new() -> Self {
        WatcherSet {
            watchers: HashMap::new(),
        }
    }

    /// Watch `path`, replacing any existing watch for it. `make_on_change` builds
    /// the callback for this path (the supervisor captures the app handle in it to
    /// emit `workspace-changed`). A path that cannot be watched is skipped (not an
    /// error) and leaves no entry, so a later retry can start it.
    pub fn watch<F, C>(&mut self, path: &str, make_on_change: F)
    where
        F: FnOnce() -> C,
        C: Fn() + Send + 'static,
    {
        match WorkspaceWatcher::start(Path::new(path), make_on_change()) {
            Ok(w) => {
                // Insert replaces (and drops) any previous watcher for this path.
                self.watchers.insert(path.to_string(), w);
            }
            Err(_) => {
                // Not watchable (missing/deleted folder): drop any stale watcher so
                // the set reflects reality, and carry on.
                self.watchers.remove(path);
            }
        }
    }

    /// Stop watching `path` (dropping the watcher releases the FS watch). A no-op
    /// if it was not being watched.
    pub fn unwatch(&mut self, path: &str) {
        self.watchers.remove(path);
    }

    /// Whether `path` currently has a live watcher.
    pub fn is_watching(&self, path: &str) -> bool {
        self.watchers.contains_key(path)
    }

    /// How many projects are currently watched.
    pub fn len(&self) -> usize {
        self.watchers.len()
    }

    pub fn is_empty(&self) -> bool {
        self.watchers.is_empty()
    }
}

/// The paths to watch under a workspace root, with their recursion mode. `docs/`
/// and `tasks/` are watched recursively; `files/` is watched non-recursively so
/// `.loop-signal` changes are seen without following the loop's scratch output.
/// Missing directories are skipped (filtered by the caller via `watch`).
fn watch_targets(root: &Path) -> Vec<(PathBuf, RecursiveMode)> {
    vec![
        (root.join("docs"), RecursiveMode::Recursive),
        (root.join("tasks"), RecursiveMode::Recursive),
        (root.join("files"), RecursiveMode::NonRecursive),
    ]
}

/// Debounce loop: block for an event, then keep draining until the channel is
/// quiet for `DEBOUNCE`, then fire the callback once. Exits when the sender is
/// dropped (watcher gone) or `stop` is set.
fn debounce_loop<F: Fn()>(
    rx: std::sync::mpsc::Receiver<()>,
    stop: Arc<AtomicBool>,
    on_change: F,
) {
    loop {
        // Block until the first event of a burst (or the channel closes).
        if rx.recv().is_err() || stop.load(Ordering::SeqCst) {
            return;
        }
        // Collapse the rest of the burst: wait out a quiet window.
        loop {
            match rx.recv_timeout(DEBOUNCE) {
                Ok(()) => continue, // more activity — keep waiting
                Err(RecvTimeoutError::Timeout) => break, // quiet — fire
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
        if stop.load(Ordering::SeqCst) {
            return;
        }
        on_change();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::{channel, RecvTimeoutError};
    use std::time::Instant;

    /// A unique temp workspace with `docs/`, `tasks/` and `files/` and one task
    /// file, torn down by the returned guard.
    struct TempWorkspace {
        root: PathBuf,
    }

    impl TempWorkspace {
        fn new(tag: u32) -> Self {
            let root = std::env::temp_dir().join(format!(
                "specloop-watcher-{}-{}",
                std::process::id(),
                tag
            ));
            let _ = std::fs::remove_dir_all(&root);
            std::fs::create_dir_all(root.join("docs")).unwrap();
            std::fs::create_dir_all(root.join("tasks")).unwrap();
            std::fs::create_dir_all(root.join("files")).unwrap();
            std::fs::write(root.join("tasks").join("001-x.yaml"), "id: '001'\n").unwrap();
            TempWorkspace { root }
        }
    }

    impl Drop for TempWorkspace {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn editing_a_task_file_fires_within_2s() {
        let ws = TempWorkspace::new(line!());
        let (tx, rx) = channel::<()>();
        let watcher = WorkspaceWatcher::start(&ws.root, move || {
            let _ = tx.send(());
        })
        .unwrap();

        // Give the watcher a moment to register before mutating (FSEvents/inotify
        // set-up is not instantaneous).
        std::thread::sleep(Duration::from_millis(100));

        let start = Instant::now();
        std::fs::write(ws.root.join("tasks").join("001-x.yaml"), "id: '001'\nx: 1\n").unwrap();

        let got = rx.recv_timeout(Duration::from_secs(2));
        assert!(
            got.is_ok(),
            "no change event within 2s (elapsed {:?})",
            start.elapsed()
        );
        assert!(start.elapsed() < Duration::from_secs(2));
        drop(watcher);
    }

    #[test]
    fn loop_signal_change_fires() {
        let ws = TempWorkspace::new(line!());
        let (tx, rx) = channel::<()>();
        let watcher = WorkspaceWatcher::start(&ws.root, move || {
            let _ = tx.send(());
        })
        .unwrap();
        std::thread::sleep(Duration::from_millis(100));

        std::fs::write(ws.root.join("files").join(".loop-signal"), "CONTINUE\nok\n").unwrap();

        assert!(
            rx.recv_timeout(Duration::from_secs(2)).is_ok(),
            "a files/.loop-signal change must fire a watcher event"
        );
        drop(watcher);
    }

    #[test]
    fn bursts_are_debounced_into_one_fire() {
        let ws = TempWorkspace::new(line!());
        let (tx, rx) = channel::<()>();
        let watcher = WorkspaceWatcher::start(&ws.root, move || {
            let _ = tx.send(());
        })
        .unwrap();
        std::thread::sleep(Duration::from_millis(100));

        // A burst of writes well inside one debounce window.
        for i in 0..5 {
            std::fs::write(
                ws.root.join("tasks").join("001-x.yaml"),
                format!("id: '001'\nn: {i}\n"),
            )
            .unwrap();
            std::thread::sleep(Duration::from_millis(10));
        }

        // First fire arrives.
        assert!(rx.recv_timeout(Duration::from_secs(2)).is_ok());
        // No second fire for the same burst within another window.
        match rx.recv_timeout(Duration::from_millis(500)) {
            Err(RecvTimeoutError::Timeout) => {} // debounced into one
            Ok(()) => panic!("burst produced more than one fire"),
            Err(RecvTimeoutError::Disconnected) => panic!("watcher dropped early"),
        }
        drop(watcher);
    }

    #[test]
    fn dropping_the_watcher_releases_the_watch() {
        let ws = TempWorkspace::new(line!());
        let (tx, rx) = channel::<()>();
        let watcher = WorkspaceWatcher::start(&ws.root, move || {
            let _ = tx.send(());
        })
        .unwrap();
        std::thread::sleep(Duration::from_millis(100));
        drop(watcher); // release

        // Changes after drop must not fire (the callback's sender is gone with the
        // debounce thread, so even a stray event cannot reach `rx`).
        std::fs::write(ws.root.join("tasks").join("001-x.yaml"), "id: '001'\nafter: 1\n").unwrap();
        assert!(
            matches!(
                rx.recv_timeout(Duration::from_millis(500)),
                Err(RecvTimeoutError::Timeout) | Err(RecvTimeoutError::Disconnected)
            ),
            "no event may fire after the watcher is dropped"
        );
    }

    #[test]
    fn start_fails_when_no_watchable_path_exists() {
        let root = std::env::temp_dir().join(format!(
            "specloop-watcher-missing-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        // No docs/tasks/files under a non-existent root → nothing to watch.
        let res = WorkspaceWatcher::start(&root, || {});
        assert!(res.is_err(), "watching a non-workspace must error");
    }

    // --- WatcherSet (ADR-006: watch every registered project) --------------

    #[test]
    fn watcher_set_watches_every_registered_project_at_startup() {
        let a = TempWorkspace::new(line!());
        let b = TempWorkspace::new(line!());
        let paths = [
            a.root.to_string_lossy().into_owned(),
            b.root.to_string_lossy().into_owned(),
        ];

        // Mirror the supervisor's launch step: watch every registered project.
        let mut set = WatcherSet::new();
        for p in &paths {
            set.watch(p, || || {});
        }

        assert_eq!(set.len(), 2, "one watcher per registered project");
        assert!(set.is_watching(&paths[0]));
        assert!(set.is_watching(&paths[1]));
    }

    #[test]
    fn watcher_set_add_starts_one_remove_stops_it() {
        let ws = TempWorkspace::new(line!());
        let path = ws.root.to_string_lossy().into_owned();

        let mut set = WatcherSet::new();
        assert!(set.is_empty());

        // Add → one watcher.
        set.watch(&path, || || {});
        assert!(set.is_watching(&path));
        assert_eq!(set.len(), 1);

        // Remove → gone.
        set.unwatch(&path);
        assert!(!set.is_watching(&path));
        assert!(set.is_empty());

        // Removing again is a harmless no-op.
        set.unwatch(&path);
        assert!(set.is_empty());
    }

    #[test]
    fn watcher_set_fires_the_per_path_callback_on_change() {
        let ws = TempWorkspace::new(line!());
        let path = ws.root.to_string_lossy().into_owned();
        let (tx, rx) = channel::<String>();

        let mut set = WatcherSet::new();
        // The callback carries the path, like the supervisor's emit does.
        let p = path.clone();
        set.watch(&path, move || move || {
            let _ = tx.send(p.clone());
        });
        std::thread::sleep(Duration::from_millis(100));

        std::fs::write(ws.root.join("tasks").join("001-x.yaml"), "id: '001'\nn: 1\n").unwrap();

        let got = rx.recv_timeout(Duration::from_secs(2));
        assert_eq!(
            got.ok().as_deref(),
            Some(path.as_str()),
            "the change callback must fire for the changed project's path"
        );
    }

    #[test]
    fn watcher_set_skips_an_unwatchable_path_without_erroring() {
        let missing = std::env::temp_dir().join(format!(
            "specloop-watcherset-missing-{}-{}",
            std::process::id(),
            line!()
        ));
        let _ = std::fs::remove_dir_all(&missing);
        let path = missing.to_string_lossy().into_owned();

        // A registered project whose folder is gone: watch() is a no-op, no entry.
        let mut set = WatcherSet::new();
        set.watch(&path, || || {});
        assert!(!set.is_watching(&path), "a missing folder leaves no watcher");
        assert!(set.is_empty());
    }
}
