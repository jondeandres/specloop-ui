//! Workspace reader (design.md → Rust backend → Workspace reader).
//!
//! Reads a Specloop workspace into typed models and computes a status summary.
//! Never writes workspace files. Optional files may be missing; a malformed task
//! file is reported per file without failing the whole read.
//!
//! The payload types carry `#[ts(export)]` so `cargo test` regenerates the
//! TypeScript bindings under `src/ipc/types/` (ADR-005).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Status of a single task. `Other` keeps an unknown status readable instead of
/// failing the parse, since task vocabularies may grow.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    Todo,
    InProgress,
    Done,
    Blocked,
    Obsolete,
    Checkpoint,
    #[serde(other)]
    Other,
}

/// The loop signal recorded in `tasks/progress.yaml`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum LoopSignal {
    Continue,
    Checkpoint,
    Blocked,
    NeedsHuman,
    Done,
    #[serde(other)]
    Other,
}

/// One `name` + `run` validation command on a task.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Validation {
    pub name: String,
    pub run: String,
}

/// A note left on a task by an earlier attempt or iteration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TaskNote {
    #[serde(default)]
    pub date: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
}

/// A single `tasks/NNN-*.yaml` file parsed into its model.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Task {
    pub id: String,
    pub title: String,
    #[serde(rename = "type")]
    pub task_type: String,
    pub status: TaskStatus,
    #[serde(default)]
    pub covers: Vec<String>,
    #[serde(default)]
    pub repo: Option<String>,
    #[serde(default)]
    pub depends_on: Vec<String>,
    #[serde(default)]
    pub origin: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub acceptance_criteria: Vec<String>,
    #[serde(default)]
    pub validation: Vec<Validation>,
    #[serde(default)]
    pub attempts: u32,
    #[serde(default)]
    pub notes: Vec<TaskNote>,
}

/// An open question from `tasks/progress.yaml`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct OpenQuestion {
    pub id: String,
    #[serde(default)]
    pub date: Option<String>,
    #[serde(default)]
    pub task: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    pub question: String,
    #[serde(default)]
    pub context: Option<String>,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default)]
    pub recommendation: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub resolution: Option<String>,
}

/// A pull request recorded in `tasks/progress.yaml`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PullRequest {
    pub repo: String,
    pub url: String,
    #[serde(default)]
    pub opened: Option<String>,
}

/// The `loop:` block of `tasks/progress.yaml`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct LoopState {
    #[serde(default)]
    pub last_signal: Option<LoopSignal>,
    #[serde(default)]
    pub last_reason: Option<String>,
    #[serde(default)]
    pub last_run: Option<String>,
}

/// `tasks/progress.yaml` — the project memory. Only the fields the UI needs are
/// modelled; the rest of the document is ignored.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Progress {
    #[serde(default)]
    pub project: Option<String>,
    #[serde(default)]
    pub updated: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub current_task: Option<String>,
    #[serde(default)]
    #[serde(rename = "loop")]
    pub loop_state: LoopState,
    #[serde(default)]
    pub open_questions: Vec<OpenQuestion>,
    #[serde(default)]
    pub pull_requests: Vec<PullRequest>,
}

/// One entry in `docs/spec-changes.yaml`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SpecChange {
    pub id: String,
    #[serde(default)]
    pub date: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub synced: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct SpecChangesFile {
    #[serde(default)]
    changes: Vec<SpecChange>,
}

/// A task file that could not be parsed. Surfaced so one bad file does not hide
/// the rest of the workspace.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TaskError {
    /// Path relative to the workspace root, e.g. `tasks/003-foo.yaml`.
    pub path: String,
    pub error: String,
}

/// Task counts broken down by status, for the status summary.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TaskCounts {
    pub todo: u32,
    pub in_progress: u32,
    pub done: u32,
    pub blocked: u32,
    pub obsolete: u32,
    pub checkpoint: u32,
    pub other: u32,
}

/// The computed status summary for the Implementation section (R10).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StatusSummary {
    pub counts: TaskCounts,
    /// Tasks done.
    pub done: u32,
    /// Total tasks excluding `obsolete`.
    pub total: u32,
    /// The `current_task` id from progress, if any.
    pub current_task: Option<String>,
    pub last_signal: Option<LoopSignal>,
    pub last_reason: Option<String>,
    pub open_questions: Vec<OpenQuestion>,
    /// Number of unsynced entries in `docs/spec-changes.yaml`.
    pub unsynced_changes: u32,
    pub pull_requests: Vec<PullRequest>,
}

/// A read Specloop workspace. `is_workspace` is false when neither `docs/` nor
/// `tasks/` exists, in which case the other fields are empty/none.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Workspace {
    /// Absolute path to the workspace root.
    pub root: String,
    pub is_workspace: bool,
    /// Raw markdown of `docs/spec.md`, if present.
    #[serde(default)]
    pub spec_markdown: Option<String>,
    /// Raw markdown of `docs/design.md`, if present.
    #[serde(default)]
    pub design_markdown: Option<String>,
    #[serde(default)]
    pub spec_changes: Vec<SpecChange>,
    /// Tasks in execution order (by id).
    #[serde(default)]
    pub tasks: Vec<Task>,
    /// Task files that failed to parse.
    #[serde(default)]
    pub task_errors: Vec<TaskError>,
    #[serde(default)]
    pub progress: Option<Progress>,
    pub summary: StatusSummary,
}

impl TaskStatus {
    fn tally(&self, counts: &mut TaskCounts) {
        match self {
            TaskStatus::Todo => counts.todo += 1,
            TaskStatus::InProgress => counts.in_progress += 1,
            TaskStatus::Done => counts.done += 1,
            TaskStatus::Blocked => counts.blocked += 1,
            TaskStatus::Obsolete => counts.obsolete += 1,
            TaskStatus::Checkpoint => counts.checkpoint += 1,
            TaskStatus::Other => counts.other += 1,
        }
    }
}

/// Read file contents if the file exists; `None` if it is absent, `Err` on any
/// other IO error.
fn read_optional(path: &Path) -> std::io::Result<Option<String>> {
    match std::fs::read_to_string(path) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// Read and summarize the Specloop workspace rooted at `root`.
///
/// Returns `Err` only for IO failures on the workspace root itself. Missing
/// optional files are tolerated; a malformed task file becomes a `TaskError`.
pub fn read_workspace(root: &Path) -> std::io::Result<Workspace> {
    let docs = root.join("docs");
    let tasks_dir = root.join("tasks");
    let is_workspace = docs.is_dir() || tasks_dir.is_dir();

    if !is_workspace {
        return Ok(Workspace {
            root: root.to_string_lossy().into_owned(),
            is_workspace: false,
            spec_markdown: None,
            design_markdown: None,
            spec_changes: Vec::new(),
            tasks: Vec::new(),
            task_errors: Vec::new(),
            progress: None,
            summary: StatusSummary::default(),
        });
    }

    let spec_markdown = read_optional(&docs.join("spec.md"))?;
    let design_markdown = read_optional(&docs.join("design.md"))?;

    let spec_changes = match read_optional(&docs.join("spec-changes.yaml"))? {
        Some(raw) => serde_yaml::from_str::<SpecChangesFile>(&raw)
            .map(|f| f.changes)
            .unwrap_or_default(),
        None => Vec::new(),
    };

    let progress = match read_optional(&tasks_dir.join("progress.yaml"))? {
        Some(raw) => serde_yaml::from_str::<Progress>(&raw).ok(),
        None => None,
    };

    let (tasks, task_errors) = read_tasks(&tasks_dir)?;

    let summary = compute_summary(&tasks, progress.as_ref(), &spec_changes);

    Ok(Workspace {
        root: root.to_string_lossy().into_owned(),
        is_workspace: true,
        spec_markdown,
        design_markdown,
        spec_changes,
        tasks,
        task_errors,
        progress,
        summary,
    })
}

/// Read every `NNN-*.yaml` task file in `tasks/` in execution (filename) order.
/// `progress.yaml` is excluded. A malformed file yields a `TaskError`.
fn read_tasks(tasks_dir: &Path) -> std::io::Result<(Vec<Task>, Vec<TaskError>)> {
    let mut files: Vec<PathBuf> = match std::fs::read_dir(tasks_dir) {
        Ok(entries) => entries
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(is_task_file)
            .collect(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((Vec::new(), Vec::new())),
        Err(e) => return Err(e),
    };
    files.sort();

    let mut tasks = Vec::new();
    let mut errors = Vec::new();
    for path in files {
        let raw = std::fs::read_to_string(&path)?;
        let rel = format!(
            "tasks/{}",
            path.file_name().unwrap_or_default().to_string_lossy()
        );
        match serde_yaml::from_str::<Task>(&raw) {
            Ok(task) => tasks.push(task),
            Err(e) => errors.push(TaskError {
                path: rel,
                error: e.to_string(),
            }),
        }
    }
    Ok((tasks, errors))
}

/// A `.yaml` file whose name is not `progress.yaml`.
fn is_task_file(path: &PathBuf) -> bool {
    if path.extension().and_then(|e| e.to_str()) != Some("yaml") {
        return false;
    }
    path.file_name().and_then(|n| n.to_str()) != Some("progress.yaml")
}

fn compute_summary(
    tasks: &[Task],
    progress: Option<&Progress>,
    spec_changes: &[SpecChange],
) -> StatusSummary {
    let mut counts = TaskCounts::default();
    for task in tasks {
        task.status.tally(&mut counts);
    }
    let total = tasks
        .iter()
        .filter(|t| t.status != TaskStatus::Obsolete)
        .count() as u32;
    let done = counts.done;

    let unsynced_changes = spec_changes.iter().filter(|c| !c.synced).count() as u32;

    StatusSummary {
        counts,
        done,
        total,
        current_task: progress.and_then(|p| p.current_task.clone()),
        last_signal: progress.and_then(|p| p.loop_state.last_signal.clone()),
        last_reason: progress.and_then(|p| p.loop_state.last_reason.clone()),
        open_questions: progress.map(|p| p.open_questions.clone()).unwrap_or_default(),
        unsynced_changes,
        pull_requests: progress.map(|p| p.pull_requests.clone()).unwrap_or_default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn fixtures_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("workspaces")
    }

    fn read_fixture(name: &str) -> Workspace {
        read_workspace(&fixtures_dir().join(name)).expect("read fixture workspace")
    }

    /// Emit a JSON snapshot of each fixture's real `read_workspace` output so the
    /// e2e contract test (tests/contract) can assert the fake backend's payloads
    /// match the real reader. `root` is rewritten to the relative fixture path so
    /// the snapshot is machine-independent. Mirrors how ts-rs exports bindings:
    /// a plain `cargo test` keeps the committed snapshots in step with the reader.
    #[test]
    fn export_fixture_snapshots() {
        let out = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("snapshots");
        std::fs::create_dir_all(&out).expect("create snapshots dir");
        for name in ["empty", "spec-only", "in-progress", "blocked", "done", "tasks-rich"] {
            let mut ws = read_fixture(name);
            ws.root = format!("tests/fixtures/workspaces/{name}");
            let json = serde_json::to_string_pretty(&ws).expect("serialize snapshot");
            std::fs::write(out.join(format!("{name}.json")), format!("{json}\n"))
                .expect("write snapshot");
        }
    }

    #[test]
    fn empty_workspace_is_a_workspace_with_no_tasks() {
        let ws = read_fixture("empty");
        assert!(ws.is_workspace);
        assert!(ws.spec_markdown.is_none());
        assert!(ws.tasks.is_empty());
        assert!(ws.task_errors.is_empty());
        assert_eq!(ws.summary.total, 0);
        assert_eq!(ws.summary.done, 0);
        assert_eq!(ws.summary.last_signal, None);
        assert_eq!(ws.summary.current_task, None);
        assert!(ws.summary.open_questions.is_empty());
        assert_eq!(ws.summary.unsynced_changes, 0);
        assert!(ws.summary.pull_requests.is_empty());
    }

    #[test]
    fn spec_only_workspace_has_spec_but_no_tasks() {
        let ws = read_fixture("spec-only");
        assert!(ws.is_workspace);
        assert!(ws.spec_markdown.as_deref().unwrap().contains("Todo CLI"));
        assert!(ws.design_markdown.is_none());
        assert!(ws.tasks.is_empty());
        assert_eq!(ws.summary.total, 0);
        assert_eq!(ws.summary.last_signal, None);
        assert_eq!(
            ws.progress.as_ref().unwrap().project.as_deref(),
            Some("Todo CLI")
        );
    }

    #[test]
    fn in_progress_workspace_counts_one_done_of_two() {
        let ws = read_fixture("in-progress");
        assert!(ws.is_workspace);
        assert_eq!(ws.tasks.len(), 2);
        // Execution order by filename: 001 then 002.
        assert_eq!(ws.tasks[0].id, "001");
        assert_eq!(ws.tasks[0].status, TaskStatus::Done);
        assert_eq!(ws.tasks[1].id, "002");
        assert_eq!(ws.tasks[1].status, TaskStatus::Todo);
        assert_eq!(ws.summary.done, 1);
        assert_eq!(ws.summary.total, 2);
        assert_eq!(ws.summary.counts.done, 1);
        assert_eq!(ws.summary.counts.todo, 1);
        assert_eq!(ws.summary.last_signal, Some(LoopSignal::Continue));
        assert_eq!(
            ws.summary.last_reason.as_deref(),
            Some("task 001 done; next is 002")
        );
        assert_eq!(ws.summary.current_task, None);
        assert!(ws.summary.open_questions.is_empty());
    }

    #[test]
    fn blocked_workspace_surfaces_the_open_question() {
        let ws = read_fixture("blocked");
        assert_eq!(ws.tasks.len(), 2);
        assert_eq!(ws.tasks[1].status, TaskStatus::Blocked);
        assert_eq!(ws.tasks[1].attempts, 3);
        assert_eq!(ws.summary.done, 1);
        assert_eq!(ws.summary.total, 2);
        assert_eq!(ws.summary.counts.blocked, 1);
        assert_eq!(ws.summary.last_signal, Some(LoopSignal::Blocked));
        assert_eq!(ws.summary.open_questions.len(), 1);
        let q = &ws.summary.open_questions[0];
        assert_eq!(q.id, "Q001");
        assert_eq!(q.kind.as_deref(), Some("spec"));
        assert_eq!(q.options, vec!["error", "no-op"]);
        assert_eq!(q.recommendation.as_deref(), Some("no-op"));
        assert_eq!(q.status.as_deref(), Some("open"));
    }

    #[test]
    fn done_workspace_is_all_done_with_a_pr() {
        let ws = read_fixture("done");
        assert_eq!(ws.tasks.len(), 2);
        assert!(ws.tasks.iter().all(|t| t.status == TaskStatus::Done));
        assert_eq!(ws.summary.done, 2);
        assert_eq!(ws.summary.total, 2);
        assert_eq!(ws.summary.last_signal, Some(LoopSignal::Done));
        assert_eq!(ws.summary.pull_requests.len(), 1);
        let pr = &ws.summary.pull_requests[0];
        assert_eq!(pr.repo, "todo-cli");
        assert_eq!(pr.url, "https://example.com/todo-cli/pull/1");
        assert_eq!(pr.opened.as_deref(), Some("2026-02-01"));
    }

    #[test]
    fn tasks_rich_covers_every_status_and_has_one_unsynced_change() {
        // The fixture the Tasks section (R6) is exercised against: one task per
        // status so the sidebar styling can be verified, and an unsynced
        // spec-change so the banner shows.
        let ws = read_fixture("tasks-rich");
        assert_eq!(ws.tasks.len(), 6);
        let statuses: Vec<TaskStatus> = ws.tasks.iter().map(|t| t.status.clone()).collect();
        for want in [
            TaskStatus::Todo,
            TaskStatus::InProgress,
            TaskStatus::Done,
            TaskStatus::Blocked,
            TaskStatus::Obsolete,
            TaskStatus::Checkpoint,
        ] {
            assert!(statuses.contains(&want), "missing status {want:?}");
        }
        // Tasks stay in execution order (by id).
        assert_eq!(
            ws.tasks.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
            ["001", "002", "003", "004", "005", "006"],
        );
        assert_eq!(ws.summary.unsynced_changes, 1);
        assert_eq!(ws.spec_changes.len(), 2);
    }

    #[test]
    fn folder_without_docs_or_tasks_is_not_a_workspace() {
        let dir = tempdir();
        std::fs::write(dir.join("README.md"), "not a workspace").unwrap();
        let ws = read_workspace(&dir).expect("read non-workspace");
        assert!(!ws.is_workspace);
        assert!(ws.tasks.is_empty());
        assert_eq!(ws.summary.total, 0);
        cleanup(&dir);
    }

    #[test]
    fn malformed_task_yaml_is_reported_without_failing_the_read() {
        let dir = tempdir();
        std::fs::create_dir_all(dir.join("tasks")).unwrap();
        std::fs::write(
            dir.join("tasks").join("001-good.yaml"),
            "id: \"001\"\ntitle: Good\ntype: build\nstatus: todo\n",
        )
        .unwrap();
        // Missing required fields + broken structure.
        std::fs::write(
            dir.join("tasks").join("002-bad.yaml"),
            "id: \"002\"\n  title: : bad indentation :\n- oops\n",
        )
        .unwrap();

        let ws = read_workspace(&dir).expect("read workspace with one bad task");
        assert!(ws.is_workspace);
        assert_eq!(ws.tasks.len(), 1, "the good task still parses");
        assert_eq!(ws.tasks[0].id, "001");
        assert_eq!(ws.task_errors.len(), 1, "the bad task is reported");
        assert_eq!(ws.task_errors[0].path, "tasks/002-bad.yaml");
        assert!(!ws.task_errors[0].error.is_empty());
        cleanup(&dir);
    }

    #[test]
    fn unsynced_spec_changes_are_counted() {
        let dir = tempdir();
        std::fs::create_dir_all(dir.join("docs")).unwrap();
        std::fs::write(
            dir.join("docs").join("spec-changes.yaml"),
            "changes:\n  - id: C001\n    synced: true\n  - id: C002\n    synced: false\n",
        )
        .unwrap();
        let ws = read_workspace(&dir).expect("read workspace with spec-changes");
        assert!(ws.is_workspace);
        assert_eq!(ws.spec_changes.len(), 2);
        assert_eq!(ws.summary.unsynced_changes, 1);
        cleanup(&dir);
    }

    // --- tiny temp-dir helper (no external crate) ---

    fn tempdir() -> PathBuf {
        let base = std::env::temp_dir();
        // Unique-ish without rand/chrono: pid + a static counter.
        use std::sync::atomic::{AtomicU32, Ordering};
        static COUNTER: AtomicU32 = AtomicU32::new(0);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = base.join(format!("specloop-ws-test-{}-{}", std::process::id(), n));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn cleanup(dir: &PathBuf) {
        let _ = std::fs::remove_dir_all(dir);
    }
}
