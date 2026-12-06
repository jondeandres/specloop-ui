//! Tool resolver (design.md → Rust backend → Tool resolver; ADR-007).
//!
//! The sidecar supervisor (next task) needs absolute paths to `node` and
//! `claude`. Apps launched from Finder/Dock get a minimal PATH, and on this
//! machine both tools live under nvm, so a plain spawn would fail. We resolve
//! each path in priority order:
//!
//!   1. a settings override (stored in SQLite, `registry::Settings`), when set;
//!   2. otherwise, ask the user's login shell once at startup
//!      (`$SHELL -lic 'command -v node claude'`) and cache the result.
//!
//! `node` must be >= 20. A missing or too-old tool is a typed error that names
//! the setting to fix, so the settings panel can point the user at it.
//!
//! Everything here is pure except `query_login_shell`: the resolution logic
//! takes the shell's output as data, so tests drive it with a fake login shell
//! and a minimal PATH without depending on what is installed.

use std::process::Command;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Minimum supported Node major version.
const MIN_NODE_MAJOR: u32 = 20;

/// Minimum supported Claude Code version (ADR-013 amendment, D018): the oldest
/// verified to honor `onFailure` on hook matchers, which the plan session's spec
/// hold needs. An older claude makes the SDK refuse every plan session.
pub const MIN_CLAUDE_VERSION: &str = "2.1.337";

/// The setting key for each tool override (also the name shown in errors).
pub const NODE_SETTING: &str = "node";
pub const CLAUDE_SETTING: &str = "claude";

/// Resolved absolute paths to the tools the sidecar needs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ToolPaths {
    /// Absolute path to the `node` binary.
    pub node: String,
    /// Absolute path to the `claude` binary.
    pub claude: String,
}

/// User-set overrides for the tool paths. An empty string means "not set"
/// (fall back to the login shell). Stored in the `settings` table.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ToolOverrides {
    /// Override for `node`, or empty to resolve via the login shell.
    pub node: String,
    /// Override for `claude`, or empty to resolve via the login shell.
    pub claude: String,
}

/// What the settings panel shows: the current overrides, plus the result of
/// resolving the paths with them — either the resolved `paths` or the typed
/// `error` (never both). The panel renders the resolved paths or the error, and
/// edits the overrides.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ToolSettings {
    /// The current user overrides (empty string = not set).
    pub overrides: ToolOverrides,
    /// The resolved paths, when resolution succeeded.
    pub paths: Option<ToolPaths>,
    /// The resolution error, when it failed.
    pub error: Option<ToolError>,
}

impl ToolSettings {
    /// Bundle overrides with the outcome of [`resolve`].
    pub fn from_resolution(overrides: ToolOverrides, result: Result<ToolPaths, ToolError>) -> Self {
        match result {
            Ok(paths) => ToolSettings {
                overrides,
                paths: Some(paths),
                error: None,
            },
            Err(error) => ToolSettings {
                overrides,
                paths: None,
                error: Some(error),
            },
        }
    }
}

/// Why tool resolution failed. Each case names the setting to fix so the
/// settings panel can tell the user exactly what to change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ToolError {
    /// A required tool was not found (not overridden and not on the login
    /// shell's PATH). `setting` is the override to set to fix it.
    MissingTool { tool: String, setting: String },
    /// `node` was found but is older than the minimum. `setting` points at the
    /// `node` override.
    NodeTooOld {
        found: String,
        minimum: u32,
        setting: String,
    },
    /// `claude` was found but is older than [`MIN_CLAUDE_VERSION`] (or its
    /// version could not be read: `found` is then `"unknown"`).
    ClaudeTooOld {
        found: String,
        minimum: String,
        setting: String,
    },
    /// The login shell could not be run or produced unreadable output.
    ShellFailed { message: String },
}

impl std::fmt::Display for ToolError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ToolError::MissingTool { tool, setting } => write!(
                f,
                "could not find {tool}: set its path in Settings (\"{setting}\")"
            ),
            ToolError::NodeTooOld {
                found,
                minimum,
                setting,
            } => write!(
                f,
                "node {found} is too old (need >= {minimum}): set a newer node in Settings (\"{setting}\")"
            ),
            ToolError::ClaudeTooOld { found, minimum, .. } => write!(
                f,
                "Update Claude Code to ≥ {minimum} (found {found}): older versions cannot hold spec edits for review"
            ),
            ToolError::ShellFailed { message } => {
                write!(f, "could not ask the login shell for the tool paths: {message}")
            }
        }
    }
}

impl std::error::Error for ToolError {}

/// What the login shell told us: the paths it found (absent = not on PATH) and
/// the node version string (absent = node not found / no version printed).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ShellQuery {
    pub node: Option<String>,
    pub claude: Option<String>,
    pub node_version: Option<String>,
}

/// Parse the major version out of a `node --version` string such as `v20.18.1`.
/// Returns `None` if it does not look like a version.
fn parse_node_major(version: &str) -> Option<u32> {
    let trimmed = version.trim().trim_start_matches('v');
    let major = trimmed.split('.').next()?;
    major.parse::<u32>().ok()
}

/// Resolve both tool paths from the overrides and a login-shell query, in
/// priority order (override wins, else the shell's result). This is the pure
/// core: callers inject `query` so the same logic is tested with a fake shell
/// and a minimal PATH.
///
/// `node` is required to be >= [`MIN_NODE_MAJOR`]. When a `node` override is in
/// effect its version is not re-checked here (we trust an explicit override and
/// avoid spawning it); only a shell-resolved `node` is version-checked, which is
/// the path the minimal-PATH case exercises.
pub fn resolve(overrides: &ToolOverrides, query: &ShellQuery) -> Result<ToolPaths, ToolError> {
    let node = resolve_one(&overrides.node, query.node.as_deref(), NODE_SETTING)?;
    let claude = resolve_one(&overrides.claude, query.claude.as_deref(), CLAUDE_SETTING)?;

    // Only version-check a shell-resolved node: an explicit override is trusted.
    if overrides.node.trim().is_empty() {
        let version = query.node_version.as_deref().unwrap_or("");
        match parse_node_major(version) {
            Some(major) if major >= MIN_NODE_MAJOR => {}
            Some(_) => {
                return Err(ToolError::NodeTooOld {
                    found: version.trim().to_string(),
                    minimum: MIN_NODE_MAJOR,
                    setting: NODE_SETTING.to_string(),
                })
            }
            // node was found on PATH but reported no / an unreadable version.
            None => {
                return Err(ToolError::ShellFailed {
                    message: format!("could not read node's version (got {version:?})"),
                })
            }
        }
    }

    Ok(ToolPaths { node, claude })
}

/// Parse `X.Y.Z` from the start of `claude --version` output such as
/// `2.1.337 (Claude Code)`. Returns `None` if it does not look like a version.
fn parse_semver(version: &str) -> Option<(u32, u32, u32)> {
    let token = version.split_whitespace().next()?.trim_start_matches('v');
    let mut parts = token.split('.').map(|p| p.parse::<u32>().ok());
    Some((parts.next()??, parts.next()??, parts.next()??))
}

/// Check a `claude --version` output against [`MIN_CLAUDE_VERSION`]. `None`
/// (the version could not be obtained) fails closed, like an old claude.
pub fn check_claude_version(version: Option<&str>) -> Result<(), ToolError> {
    let minimum = parse_semver(MIN_CLAUDE_VERSION).expect("MIN_CLAUDE_VERSION is X.Y.Z");
    let found = version.and_then(parse_semver);
    match found {
        Some(v) if v >= minimum => Ok(()),
        _ => Err(ToolError::ClaudeTooOld {
            found: found
                .map(|(a, b, c)| format!("{a}.{b}.{c}"))
                .unwrap_or_else(|| "unknown".to_string()),
            minimum: MIN_CLAUDE_VERSION.to_string(),
            setting: CLAUDE_SETTING.to_string(),
        }),
    }
}

/// [`resolve`], then check the resolved claude's version. `claude_version` is
/// injected (the real one runs `claude --version`, see [`query_claude_version`])
/// so the check is unit-tested without a real claude.
pub fn resolve_checked(
    overrides: &ToolOverrides,
    query: &ShellQuery,
    claude_version: impl FnOnce(&ToolPaths) -> Option<String>,
) -> Result<ToolPaths, ToolError> {
    let paths = resolve(overrides, query)?;
    check_claude_version(claude_version(&paths).as_deref())?;
    Ok(paths)
}

/// Run `<claude> --version` with the resolved node's directory first on PATH
/// (an npm-installed claude may be a `#!/usr/bin/env node` script, and a
/// Finder-launched app has a minimal PATH). `None` if it cannot be run.
pub fn query_claude_version(paths: &ToolPaths) -> Option<String> {
    let node_dir = std::path::Path::new(&paths.node).parent()?;
    let path = match std::env::var_os("PATH") {
        Some(existing) => {
            let mut dirs = vec![node_dir.to_path_buf()];
            dirs.extend(std::env::split_paths(&existing));
            std::env::join_paths(dirs).ok()?
        }
        None => node_dir.as_os_str().to_owned(),
    };
    let output = Command::new(&paths.claude)
        .arg("--version")
        .env("PATH", path)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

/// Resolve one tool: a non-empty override wins; otherwise the shell result; a
/// missing value is a `MissingTool` error naming the setting.
fn resolve_one(
    override_value: &str,
    shell_value: Option<&str>,
    setting: &str,
) -> Result<String, ToolError> {
    let override_value = override_value.trim();
    if !override_value.is_empty() {
        return Ok(override_value.to_string());
    }
    match shell_value.map(str::trim).filter(|s| !s.is_empty()) {
        Some(path) => Ok(path.to_string()),
        None => Err(ToolError::MissingTool {
            tool: setting.to_string(),
            setting: setting.to_string(),
        }),
    }
}

/// Ask the user's login shell for the tool paths and node's version. Runs
/// `$SHELL -lic 'command -v node; command -v claude; node --version'` so the
/// user's nvm/PATH setup is applied (Finder/Dock launches have a minimal PATH).
/// The three lines map to `node`, `claude`, `node_version`; an empty or missing
/// line means the shell did not find that tool. This is the only impure part;
/// [`resolve`] takes its output as data.
pub fn query_login_shell() -> Result<ShellQuery, ToolError> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());
    run_shell_query(&shell)
}

/// Run `shell -lic '<probe>'` and parse its three output lines. Split out so a
/// test can point it at a fake login shell script.
pub fn run_shell_query(shell: &str) -> Result<ShellQuery, ToolError> {
    const PROBE: &str = "command -v node; command -v claude; node --version";
    let output = Command::new(shell)
        .args(["-lic", PROBE])
        .output()
        .map_err(|e| ToolError::ShellFailed {
            message: format!("{shell}: {e}"),
        })?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(parse_shell_output(&stdout))
}

/// Parse the three-line probe output into a [`ShellQuery`]. Blank lines (the
/// shell printed nothing for a missing tool) become `None`. Tolerant of extra
/// trailing lines a noisy login shell may print after the probe.
fn parse_shell_output(stdout: &str) -> ShellQuery {
    let mut lines = stdout.lines();
    let node = lines.next().map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let claude = lines.next().map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let node_version = lines
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    ShellQuery {
        node,
        claude,
        node_version,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn q(node: Option<&str>, claude: Option<&str>, ver: Option<&str>) -> ShellQuery {
        ShellQuery {
            node: node.map(String::from),
            claude: claude.map(String::from),
            node_version: ver.map(String::from),
        }
    }

    #[test]
    fn override_wins_over_the_login_shell() {
        let overrides = ToolOverrides {
            node: "/opt/custom/node".to_string(),
            claude: "/opt/custom/claude".to_string(),
        };
        // The shell found different paths — the override must win, and an
        // overridden node is NOT version-checked (no v-string needed).
        let query = q(
            Some("/usr/local/bin/node"),
            Some("/usr/local/bin/claude"),
            Some("v18.0.0"),
        );
        let paths = resolve(&overrides, &query).unwrap();
        assert_eq!(paths.node, "/opt/custom/node");
        assert_eq!(paths.claude, "/opt/custom/claude");
    }

    #[test]
    fn login_shell_output_is_parsed_and_used() {
        let overrides = ToolOverrides::default();
        let query = q(
            Some("/home/u/.nvm/versions/node/v20.18.1/bin/node"),
            Some("/home/u/.nvm/versions/node/v20.18.1/bin/claude"),
            Some("v20.18.1"),
        );
        let paths = resolve(&overrides, &query).unwrap();
        assert_eq!(paths.node, "/home/u/.nvm/versions/node/v20.18.1/bin/node");
        assert_eq!(paths.claude, "/home/u/.nvm/versions/node/v20.18.1/bin/claude");
    }

    #[test]
    fn a_missing_tool_is_a_typed_error_naming_the_setting() {
        let overrides = ToolOverrides::default();
        // claude not on PATH; node is fine.
        let query = q(Some("/usr/bin/node"), None, Some("v20.0.0"));
        let err = resolve(&overrides, &query).unwrap_err();
        match &err {
            ToolError::MissingTool { tool, setting } => {
                assert_eq!(tool, CLAUDE_SETTING);
                assert_eq!(setting, CLAUDE_SETTING);
            }
            other => panic!("expected MissingTool, got {other:?}"),
        }
        assert!(err.to_string().contains("Settings"));
    }

    #[test]
    fn node_below_the_minimum_is_a_typed_error() {
        let overrides = ToolOverrides::default();
        let query = q(Some("/usr/bin/node"), Some("/usr/bin/claude"), Some("v18.19.0"));
        let err = resolve(&overrides, &query).unwrap_err();
        match &err {
            ToolError::NodeTooOld {
                found,
                minimum,
                setting,
            } => {
                assert_eq!(found, "v18.19.0");
                assert_eq!(*minimum, MIN_NODE_MAJOR);
                assert_eq!(setting, NODE_SETTING);
            }
            other => panic!("expected NodeTooOld, got {other:?}"),
        }
    }

    fn ok_query() -> ShellQuery {
        q(Some("/usr/bin/node"), Some("/usr/bin/claude"), Some("v20.18.1"))
    }

    #[test]
    fn claude_at_or_above_the_minimum_resolves() {
        for v in ["2.1.337 (Claude Code)", "2.1.400 (Claude Code)", "2.2.0", "3.0.0 (Claude Code)"] {
            let paths = resolve_checked(&ToolOverrides::default(), &ok_query(), |_| Some(v.to_string()));
            assert!(paths.is_ok(), "{v} should be accepted: {paths:?}");
        }
    }

    #[test]
    fn claude_below_the_minimum_is_a_typed_error_saying_update() {
        let err = resolve_checked(&ToolOverrides::default(), &ok_query(), |_| {
            Some("2.1.197 (Claude Code)".to_string())
        })
        .unwrap_err();
        assert_eq!(
            err,
            ToolError::ClaudeTooOld {
                found: "2.1.197".to_string(),
                minimum: MIN_CLAUDE_VERSION.to_string(),
                setting: CLAUDE_SETTING.to_string(),
            }
        );
        // The Plan chat shows this Display text instead of the SDK startup error.
        assert!(err.to_string().starts_with(&format!("Update Claude Code to \u{2265} {MIN_CLAUDE_VERSION}")));
        assert!(err.to_string().contains("found 2.1.197"));
    }

    #[test]
    fn an_unreadable_claude_version_fails_closed() {
        for v in [None, Some("garbage".to_string()), Some(String::new())] {
            let err = resolve_checked(&ToolOverrides::default(), &ok_query(), |_| v.clone()).unwrap_err();
            assert!(
                matches!(&err, ToolError::ClaudeTooOld { found, .. } if found == "unknown"),
                "{v:?} → {err:?}"
            );
        }
    }

    #[test]
    fn the_claude_version_check_runs_on_the_resolved_override_path() {
        let overrides = ToolOverrides {
            node: String::new(),
            claude: "/opt/custom/claude".to_string(),
        };
        let mut seen = None;
        let _ = resolve_checked(&overrides, &ok_query(), |p| {
            seen = Some(p.claude.clone());
            Some("2.1.337".to_string())
        })
        .unwrap();
        assert_eq!(seen.as_deref(), Some("/opt/custom/claude"));
    }

    #[test]
    fn a_resolution_error_wins_over_the_version_check() {
        let query = q(Some("/usr/bin/node"), None, Some("v20.0.0"));
        let err = resolve_checked(&ToolOverrides::default(), &query, |_| panic!("not called")).unwrap_err();
        assert!(matches!(err, ToolError::MissingTool { .. }));
    }

    #[test]
    #[cfg(unix)]
    fn queries_the_version_from_a_fake_claude_binary() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("specloop-claude-ver-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let claude = dir.join("claude");
        fs::write(&claude, "#!/bin/sh\necho '2.1.197 (Claude Code)'\n").unwrap();
        fs::set_permissions(&claude, fs::Permissions::from_mode(0o755)).unwrap();
        let paths = ToolPaths {
            node: dir.join("node").to_string_lossy().into_owned(),
            claude: claude.to_string_lossy().into_owned(),
        };
        assert_eq!(query_claude_version(&paths).as_deref(), Some("2.1.197 (Claude Code)"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parses_node_major_from_version_strings() {
        assert_eq!(parse_node_major("v20.18.1"), Some(20));
        assert_eq!(parse_node_major("22.0.0"), Some(22));
        assert_eq!(parse_node_major("  v20.1.0 \n"), Some(20));
        assert_eq!(parse_node_major("not-a-version"), None);
        assert_eq!(parse_node_major(""), None);
    }

    #[test]
    fn parses_three_line_shell_output() {
        let out = "/usr/bin/node\n/usr/bin/claude\nv20.18.1\n";
        let q = parse_shell_output(out);
        assert_eq!(q.node.as_deref(), Some("/usr/bin/node"));
        assert_eq!(q.claude.as_deref(), Some("/usr/bin/claude"));
        assert_eq!(q.node_version.as_deref(), Some("v20.18.1"));
    }

    #[test]
    fn missing_tool_lines_parse_as_none() {
        // `command -v` prints nothing for a missing tool: a blank line.
        let out = "/usr/bin/node\n\nv20.18.1\n";
        let q = parse_shell_output(out);
        assert_eq!(q.node.as_deref(), Some("/usr/bin/node"));
        assert_eq!(q.claude, None);
        assert_eq!(q.node_version.as_deref(), Some("v20.18.1"));
    }

    /// End-to-end through a real shell with a minimal PATH and a fake login
    /// shell: the resolver must still find the tools the fake shell reports.
    /// This is the acceptance criterion "resolution works with a minimal PATH".
    #[test]
    #[cfg(unix)]
    fn resolves_through_a_fake_login_shell_with_a_minimal_path() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!(
            "specloop-tools-test-{}-{}",
            std::process::id(),
            line!()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        // A fake login shell: ignores its args and prints the three probe lines
        // a real `$SHELL -lic '…'` would, as if node/claude live under nvm.
        let fake_shell = dir.join("fake-login-shell");
        fs::write(
            &fake_shell,
            "#!/usr/bin/env bash\nprintf '%s\\n' \
             '/home/u/.nvm/versions/node/v20.18.1/bin/node' \
             '/home/u/.nvm/versions/node/v20.18.1/bin/claude' \
             'v20.18.1'\n",
        )
        .unwrap();
        fs::set_permissions(&fake_shell, fs::Permissions::from_mode(0o755)).unwrap();

        // Run the shell query with a deliberately minimal PATH: the resolver
        // depends only on what the (fake) login shell reports, not the caller's
        // environment, so this still resolves.
        let query = with_minimal_path(|| run_shell_query(fake_shell.to_str().unwrap()).unwrap());

        let paths = resolve(&ToolOverrides::default(), &query).unwrap();
        assert_eq!(paths.node, "/home/u/.nvm/versions/node/v20.18.1/bin/node");
        assert_eq!(paths.claude, "/home/u/.nvm/versions/node/v20.18.1/bin/claude");

        let _ = fs::remove_dir_all(&dir);
    }

    /// Run `f` with `PATH=/usr/bin:/bin`, restoring the previous PATH after.
    #[cfg(unix)]
    fn with_minimal_path<T>(f: impl FnOnce() -> T) -> T {
        let saved = std::env::var_os("PATH");
        std::env::set_var("PATH", "/usr/bin:/bin");
        let out = f();
        match saved {
            Some(p) => std::env::set_var("PATH", p),
            None => std::env::remove_var("PATH"),
        }
        out
    }
}
