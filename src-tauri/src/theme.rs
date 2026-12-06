//! Theme preference (R12, ADR-009).
//!
//! The user chooses Light, Dark or System. The choice is persisted in the SQLite
//! `settings` table (key `theme`, ADR-007's store) so it survives a restart. The
//! frontend's `ThemeProvider` resolves `System` to light or dark at runtime via
//! `matchMedia` and always sets `data-theme` on `<html>`; the backend only stores
//! and returns the raw preference.
//!
//! `Theme` carries `#[ts(export)]` so `cargo test` regenerates its TypeScript
//! binding under `src/ipc/types/`; it serializes as `"light" | "dark" | "system"`.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// The setting key the theme preference is stored under.
pub const THEME_SETTING: &str = "theme";

/// The user's theme preference. `System` follows the OS; the resolution to an
/// actual light/dark value happens in the frontend.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum Theme {
    Light,
    Dark,
    System,
}

impl Theme {
    /// The stored string form, matching the serde (and TS) representation.
    pub fn as_str(self) -> &'static str {
        match self {
            Theme::Light => "light",
            Theme::Dark => "dark",
            Theme::System => "system",
        }
    }

    /// Parse a stored value back to a `Theme`. An unknown or absent value falls
    /// back to `System` — the sensible default on first launch (follow the OS).
    pub fn parse(value: Option<&str>) -> Theme {
        match value {
            Some("light") => Theme::Light,
            Some("dark") => Theme::Dark,
            _ => Theme::System,
        }
    }
}

impl Default for Theme {
    fn default() -> Self {
        Theme::System
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_through_its_string_form() {
        for t in [Theme::Light, Theme::Dark, Theme::System] {
            assert_eq!(Theme::parse(Some(t.as_str())), t);
        }
    }

    #[test]
    fn absent_or_unknown_defaults_to_system() {
        assert_eq!(Theme::parse(None), Theme::System);
        assert_eq!(Theme::parse(Some("")), Theme::System);
        assert_eq!(Theme::parse(Some("sepia")), Theme::System);
        assert_eq!(Theme::default(), Theme::System);
    }

    #[test]
    fn serializes_as_lowercase_for_the_frontend() {
        assert_eq!(serde_json::to_string(&Theme::Light).unwrap(), "\"light\"");
        assert_eq!(serde_json::to_string(&Theme::Dark).unwrap(), "\"dark\"");
        assert_eq!(serde_json::to_string(&Theme::System).unwrap(), "\"system\"");
    }

    /// The theme choice is persisted in the `settings` table and must survive a
    /// restart (R12). Reopening the same database file returns the stored value;
    /// a fresh database with nothing stored defaults to `System`.
    #[test]
    fn theme_settings_survive_reopening_the_store() {
        use crate::registry::Store;

        let dir = std::env::temp_dir().join(format!(
            "specloop-theme-test-{}-{}",
            std::process::id(),
            line!()
        ));
        let db = dir.join("app.db");
        let _ = std::fs::remove_dir_all(&dir);

        {
            let store = Store::open(&db).unwrap();
            // A fresh store has no theme stored: that resolves to System.
            assert_eq!(Theme::parse(store.get_setting(THEME_SETTING).unwrap().as_deref()), Theme::System);
            store.set_setting(THEME_SETTING, Theme::Dark.as_str()).unwrap();
        } // store dropped: connection closed, as on quit.

        // Reopen the same file (a restart): the choice is still Dark.
        let store = Store::open(&db).unwrap();
        let stored = store.get_setting(THEME_SETTING).unwrap();
        assert_eq!(Theme::parse(stored.as_deref()), Theme::Dark);

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
