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
}
