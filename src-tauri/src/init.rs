//! "New project" — scaffold a Specloop workspace with the plugin's
//! `bin/specloop-init` (design.md → Rust backend → Project registry).
//!
//! The init binary lives under the Claude plugin cache at
//! `<cache>/*/specloop/*/bin/specloop-init`. There can be several versions
//! (one directory per installed revision); we pick the most recently modified
//! one as "newest". An explicit override (from app settings) wins over
//! discovery. Everything here is pure except `run_init`, so discovery is
//! testable against a stub plugin cache.

use std::path::{Path, PathBuf};
use std::process::Command;

use crate::workspace::read_workspace;

/// Relative location of the init binary inside one plugin version directory.
const INIT_REL: &str = "bin/specloop-init";

/// Errors the "new project" flow surfaces to the UI.
#[derive(Debug)]
pub enum InitError {
    /// No `bin/specloop-init` found in the plugin cache and no override given.
    InitNotFound,
    /// The chosen folder already has contents, so it cannot be initialized.
    FolderNotEmpty(String),
    /// `specloop-init` ran but the folder is still not a Specloop workspace.
    NotInitialized(String),
    /// A filesystem error.
    Io(std::io::Error),
    /// `specloop-init` exited non-zero; carries its combined output.
    InitFailed(String),
}

impl std::fmt::Display for InitError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            InitError::InitNotFound => write!(
                f,
                "could not find the Specloop plugin's specloop-init; set its path in settings"
            ),
            InitError::FolderNotEmpty(p) => {
                write!(f, "\"{p}\" is not empty: pick an empty folder for a new project")
            }
            InitError::NotInitialized(p) => {
                write!(f, "\"{p}\" was not initialized as a Specloop workspace")
            }
            InitError::Io(e) => write!(f, "could not create the project: {e}"),
            InitError::InitFailed(out) => write!(f, "specloop-init failed: {out}"),
        }
    }
}

impl std::error::Error for InitError {}

impl From<std::io::Error> for InitError {
    fn from(e: std::io::Error) -> Self {
        InitError::Io(e)
    }
}

/// Find `bin/specloop-init` in the plugin cache, newest version first.
///
/// `cache_root` is the Claude plugin cache (`~/.claude/plugins/cache`). We look
/// for `*/specloop/*/bin/specloop-init` and return the one whose version
/// directory was modified most recently. Version directory names are opaque
/// (commit hashes or semver), so modification time is the only reliable "newest"
/// signal. Returns `None` when nothing matches.
pub fn discover_init(cache_root: &Path) -> Option<PathBuf> {
    let mut candidates: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();

    // cache_root/<marketplace>/specloop/<version>/bin/specloop-init
    let marketplaces = std::fs::read_dir(cache_root).ok()?;
    for market in marketplaces.flatten() {
        let specloop = market.path().join("specloop");
        let versions = match std::fs::read_dir(&specloop) {
            Ok(v) => v,
            Err(_) => continue,
        };
        for version in versions.flatten() {
            let bin = version.path().join(INIT_REL);
            if !bin.is_file() {
                continue;
            }
            let mtime = version
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(std::time::UNIX_EPOCH);
            candidates.push((mtime, bin));
        }
    }

    candidates.sort_by(|a, b| a.0.cmp(&b.0));
    candidates.pop().map(|(_, bin)| bin)
}

/// Resolve the init binary: an explicit override (from settings) wins; else
/// discover the newest one in the plugin cache.
pub fn resolve_init(override_path: Option<&str>, cache_root: &Path) -> Result<PathBuf, InitError> {
    if let Some(p) = override_path.filter(|p| !p.is_empty()) {
        let path = PathBuf::from(p);
        if path.is_file() {
            return Ok(path);
        }
        return Err(InitError::InitNotFound);
    }
    discover_init(cache_root).ok_or(InitError::InitNotFound)
}

/// Whether a folder is empty (or does not yet exist). Hidden files count, so a
/// folder with only a `.git` is considered non-empty.
fn is_empty_folder(path: &Path) -> Result<bool, InitError> {
    match std::fs::read_dir(path) {
        Ok(mut entries) => Ok(entries.next().is_none()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Err(e) => Err(InitError::Io(e)),
    }
}

/// Create a new Specloop project in `folder` by running `init_bin` there.
///
/// Refuses a non-empty folder. Runs the init script with the folder as its
/// argument, then verifies the result is a Specloop workspace. Returns on
/// success; the caller records the project in the registry.
pub fn new_project(init_bin: &Path, folder: &str) -> Result<(), InitError> {
    let path = Path::new(folder);
    if !is_empty_folder(path)? {
        return Err(InitError::FolderNotEmpty(folder.to_string()));
    }
    std::fs::create_dir_all(path)?;

    let output = Command::new(init_bin).arg(folder).output()?;
    if !output.status.success() {
        let mut combined = String::from_utf8_lossy(&output.stderr).into_owned();
        combined.push_str(&String::from_utf8_lossy(&output.stdout));
        return Err(InitError::InitFailed(combined.trim().to_string()));
    }

    // Trust nothing but the reader: the folder must now be a workspace.
    let ws = read_workspace(path).map_err(InitError::Io)?;
    if !ws.is_workspace {
        return Err(InitError::NotInitialized(folder.to_string()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// A unique scratch dir under the OS temp dir for one test.
    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "specloop-init-test-{}-{}-{}",
            std::process::id(),
            tag,
            line!()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Lay down a fake plugin cache `<root>/<market>/specloop/<version>/bin/specloop-init`
    /// whose init script, when run, scaffolds a minimal Specloop workspace in its
    /// first argument (so `read_workspace` recognises it).
    fn stub_plugin(root: &Path, market: &str, version: &str) -> PathBuf {
        let bin_dir = root.join(market).join("specloop").join(version).join("bin");
        fs::create_dir_all(&bin_dir).unwrap();
        let bin = bin_dir.join("specloop-init");
        // Minimal scaffolder: makes docs/ and tasks/ so is_workspace is true.
        fs::write(
            &bin,
            "#!/usr/bin/env bash\nset -e\nTARGET=\"${1:-$PWD}\"\nmkdir -p \"$TARGET/docs\" \"$TARGET/tasks\"\ntouch \"$TARGET/docs/.gitkeep\" \"$TARGET/tasks/.gitkeep\"\n",
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&bin, fs::Permissions::from_mode(0o755)).unwrap();
        }
        bin
    }

    #[test]
    fn discover_picks_the_most_recently_modified_version() {
        let root = scratch("discover");
        let old = stub_plugin(&root, "nodea-sh", "aaa-old");
        let new = stub_plugin(&root, "nodea-sh", "bbb-new");

        // Make `new`'s version dir strictly newer than `old`'s.
        let old_ver = old.parent().unwrap().parent().unwrap();
        let new_ver = new.parent().unwrap().parent().unwrap();
        let t_old = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000);
        let t_new = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(2_000);
        filetime_set(old_ver, t_old);
        filetime_set(new_ver, t_new);

        let found = discover_init(&root).expect("should find an init binary");
        assert_eq!(found, new, "newest-by-mtime version wins");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn discover_returns_none_when_nothing_matches() {
        let root = scratch("empty-cache");
        assert!(discover_init(&root).is_none());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_prefers_an_explicit_override() {
        // Discovery cache has exactly one plugin; the override points elsewhere.
        let root = scratch("override");
        let discovered = stub_plugin(&root, "nodea-sh", "disc");
        let override_root = scratch("override-ovr");
        let override_bin = stub_plugin(&override_root, "other", "ovr");

        let got = resolve_init(Some(override_bin.to_str().unwrap()), &root).unwrap();
        assert_eq!(got, override_bin, "override wins over discovery");

        // An empty override falls back to discovery (the one plugin in `root`).
        let got = resolve_init(Some(""), &root).unwrap();
        assert_eq!(got, discovered);

        // A bad override is an error (does not silently fall back).
        let err = resolve_init(Some("/no/such/specloop-init"), &root).unwrap_err();
        assert!(matches!(err, InitError::InitNotFound));

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&override_root);
    }

    #[test]
    fn new_project_initializes_an_empty_folder() {
        let root = scratch("new-ok");
        let bin = stub_plugin(&root, "nodea-sh", "v1");
        let folder = root.join("my-project");

        new_project(&bin, folder.to_str().unwrap()).unwrap();

        // The stub scaffolded a workspace the reader recognises.
        let ws = read_workspace(&folder).unwrap();
        assert!(ws.is_workspace);
        assert!(folder.join("docs").is_dir());
        assert!(folder.join("tasks").is_dir());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn new_project_refuses_a_non_empty_folder() {
        let root = scratch("new-nonempty");
        let bin = stub_plugin(&root, "nodea-sh", "v1");
        let folder = root.join("occupied");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("README.md"), "hello").unwrap();

        let err = new_project(&bin, folder.to_str().unwrap()).unwrap_err();
        match &err {
            InitError::FolderNotEmpty(p) => assert!(p.contains("occupied")),
            other => panic!("expected FolderNotEmpty, got {other:?}"),
        }
        assert!(err.to_string().contains("not empty"));
        // Nothing was scaffolded.
        assert!(!folder.join("docs").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn new_project_reports_a_failing_init() {
        let root = scratch("new-fail");
        // An init script that exits non-zero without scaffolding.
        let bin_dir = root.join("nodea-sh").join("specloop").join("bad").join("bin");
        fs::create_dir_all(&bin_dir).unwrap();
        let bin = bin_dir.join("specloop-init");
        fs::write(&bin, "#!/usr/bin/env bash\necho boom >&2\nexit 3\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&bin, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let folder = root.join("target");

        let err = new_project(&bin, folder.to_str().unwrap()).unwrap_err();
        match &err {
            InitError::InitFailed(out) => assert!(out.contains("boom")),
            other => panic!("expected InitFailed, got {other:?}"),
        }

        let _ = fs::remove_dir_all(&root);
    }

    /// Set a path's mtime deterministically (no clock races, no extra crate):
    /// `File::set_times` is stable and works on a directory handle on unix.
    fn filetime_set(path: &Path, t: std::time::SystemTime) {
        let f = fs::File::open(path).expect("open dir for set_times");
        let times = fs::FileTimes::new().set_modified(t);
        f.set_times(times).expect("set_times");
    }
}
