//! Device preferences, independent of document layout and build configuration.
pub(crate) mod recent;
use crate::document::NoteKind;
use crate::theme::{ThemeMode, ThemePreset, ThemeSettings};
use std::path::{Path, PathBuf};

pub fn path() -> Result<PathBuf, String> {
    let base = if cfg!(target_os = "windows") {
        std::env::var_os("APPDATA").map(PathBuf::from)
    } else if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Library/Application Support"))
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .filter(|value| Path::new(value).is_absolute())
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))
    };
    base.map(|base| base.join("infinite-editor/settings.toml"))
        .ok_or_else(|| "无法确定用户配置目录".into())
}

fn read(path: &Path) -> Result<Option<toml::Table>, String> {
    match std::fs::read_to_string(path) {
        Ok(source) => source
            .parse::<toml::Table>()
            .map(Some)
            .map_err(|error| format!("{}：{error}", path.display())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("{}：{error}", path.display())),
    }
}

fn style(table: &toml::Table) -> Result<bool, String> {
    let Some(appearance) = table.get("appearance") else {
        return Ok(false);
    };
    let appearance = appearance.as_table().ok_or("appearance 必须是配置表")?;
    match appearance.get("dialog_style") {
        None => Ok(false),
        Some(toml::Value::String(value)) if value == "a" => Ok(false),
        Some(toml::Value::String(value)) if value == "b" => Ok(true),
        _ => Err("appearance.dialog_style 必须为 \"a\" 或 \"b\"".into()),
    }
}

fn theme(table: &toml::Table) -> Result<ThemeSettings, String> {
    let mut result = ThemeSettings::default();
    let Some(appearance) = table.get("appearance") else {
        return Ok(result);
    };
    let appearance = appearance.as_table().ok_or("appearance 必须是配置表")?;
    if let Some(value) = appearance.get("theme_mode") {
        result.mode = value
            .as_str()
            .and_then(ThemeMode::parse)
            .ok_or("appearance.theme_mode 必须为 light 或 dark")?;
    }
    if let Some(value) = appearance.get("theme_preset") {
        result.preset = value
            .as_str()
            .and_then(ThemePreset::parse)
            .ok_or("appearance.theme_preset 无效")?;
    }
    if let Some(value) = appearance.get("theme_color") {
        let color = value
            .as_str()
            .ok_or("appearance.theme_color 必须为颜色字符串")?;
        if !ThemeSettings::valid_color(color) {
            return Err("appearance.theme_color 必须为 #RRGGBB".into());
        }
        result.custom_color = color.to_ascii_lowercase();
    }
    Ok(result)
}

/// None means first launch: migrate the previous WebView preference.
pub fn load() -> Result<Option<bool>, String> {
    read(&path()?)?.as_ref().map(style).transpose()
}

pub fn save(style_b: bool) -> Result<(), String> {
    save_to(&path()?, style_b)
}

pub fn load_theme() -> Result<Option<ThemeSettings>, String> {
    read(&path()?)?.as_ref().map(theme).transpose()
}

pub fn save_theme(settings: &ThemeSettings) -> Result<(), String> {
    save_theme_to(&path()?, settings)
}

fn auto_save(table: &toml::Table) -> Result<bool, String> {
    match table.get("auto_save") {
        None => Ok(false),
        Some(value) => value
            .as_bool()
            .ok_or_else(|| "auto_save 必须为布尔值".into()),
    }
}

pub fn load_auto_save() -> Result<bool, String> {
    auto_save(&read(&path()?)?.unwrap_or_default())
}

pub fn save_auto_save(enabled: bool) -> Result<(), String> {
    save_auto_save_to(&path()?, enabled)
}

fn save_auto_save_to(path: &Path, enabled: bool) -> Result<(), String> {
    let mut table = read(path)?.unwrap_or_default();
    auto_save(&table)?;
    table.insert("auto_save".into(), toml::Value::Boolean(enabled));
    write(path, &table)
}

fn note_default(table: &toml::Table) -> Result<NoteKind, String> {
    let Some(notes) = table.get("notes") else {
        return Ok(NoteKind::default());
    };
    let notes = notes.as_table().ok_or("notes 必须是配置表")?;
    match notes.get("default_kind") {
        None => Ok(NoteKind::default()),
        Some(value) => value
            .as_str()
            .and_then(NoteKind::parse)
            .ok_or_else(|| "notes.default_kind 必须为 footnote 或 endnote".into()),
    }
}

pub fn load_note_default() -> Result<NoteKind, String> {
    read(&path()?)?
        .as_ref()
        .map(note_default)
        .transpose()
        .map(|kind| kind.unwrap_or_default())
}

pub fn save_note_default(kind: NoteKind) -> Result<(), String> {
    save_note_default_to(&path()?, kind)
}

fn save_note_default_to(path: &Path, kind: NoteKind) -> Result<(), String> {
    let mut table = read(path)?.unwrap_or_default();
    note_default(&table)?;
    table
        .entry("notes")
        .or_insert_with(|| toml::Value::Table(toml::Table::new()))
        .as_table_mut()
        .ok_or("notes 必须是配置表")?
        .insert(
            "default_kind".into(),
            toml::Value::String(kind.as_str().into()),
        );
    write(path, &table)
}

fn save_to(path: &Path, style_b: bool) -> Result<(), String> {
    let mut table = read(path)?.unwrap_or_default();
    // Do not silently overwrite malformed settings; retain unknown fields.
    style(&table)?;
    let appearance = table
        .entry("appearance")
        .or_insert_with(|| toml::Value::Table(toml::Table::new()));
    appearance
        .as_table_mut()
        .ok_or("appearance 必须是配置表")?
        .insert(
            "dialog_style".into(),
            toml::Value::String(if style_b { "b" } else { "a" }.into()),
        );
    write(path, &table)
}

fn save_theme_to(path: &Path, settings: &ThemeSettings) -> Result<(), String> {
    if !ThemeSettings::valid_color(&settings.custom_color) {
        return Err("主题颜色必须为 #RRGGBB".into());
    }
    let mut table = read(path)?.unwrap_or_default();
    style(&table)?;
    theme(&table)?;
    let appearance = table
        .entry("appearance")
        .or_insert_with(|| toml::Value::Table(toml::Table::new()))
        .as_table_mut()
        .ok_or("appearance 必须是配置表")?;
    appearance.insert(
        "theme_mode".into(),
        toml::Value::String(settings.mode.key().into()),
    );
    appearance.insert(
        "theme_preset".into(),
        toml::Value::String(settings.preset.key().into()),
    );
    appearance.insert(
        "theme_color".into(),
        toml::Value::String(settings.custom_color.to_ascii_lowercase()),
    );
    write(path, &table)
}

fn write(path: &Path, table: &toml::Table) -> Result<(), String> {
    let source = toml::to_string_pretty(&table).map_err(|error| error.to_string())?;
    let parent = path.parent().ok_or("配置文件缺少父目录")?;
    std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    crate::storage::atomic_write(path, source.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_save_is_global_and_survives_other_settings_changes() {
        let path =
            std::env::temp_dir().join(format!("infinite-auto-save-{}.toml", std::process::id()));
        assert!(!auto_save(&toml::Table::new()).unwrap());
        save_auto_save_to(&path, true).unwrap();
        save_to(&path, true).unwrap();
        assert!(auto_save(&read(&path).unwrap().unwrap()).unwrap());
        save_auto_save_to(&path, false).unwrap();
        let table = read(&path).unwrap().unwrap();
        assert!(!auto_save(&table).unwrap());
        assert!(style(&table).unwrap());
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn note_preferences_round_trip_and_preserve_other_settings() {
        let directory =
            std::env::temp_dir().join(format!("infinite-note-settings-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("settings.toml");
        assert_eq!(
            note_default(&toml::Table::new()).unwrap(),
            NoteKind::Endnote
        );
        std::fs::write(
            &path,
            "custom = 42\n[appearance]\ndialog_style = 'b'\n[notes]\nfuture_option = true\n",
        )
        .unwrap();
        save_note_default_to(&path, NoteKind::Footnote).unwrap();
        let table = read(&path).unwrap().unwrap();
        assert_eq!(note_default(&table).unwrap(), NoteKind::Footnote);
        assert_eq!(table["custom"].as_integer(), Some(42));
        assert_eq!(table["notes"]["future_option"].as_bool(), Some(true));
        assert!(style(&table).unwrap());
        save_theme_to(&path, &ThemeSettings::default()).unwrap();
        save_to(&path, false).unwrap();
        assert_eq!(
            note_default(&read(&path).unwrap().unwrap()).unwrap(),
            NoteKind::Footnote
        );
        save_note_default_to(&path, NoteKind::Endnote).unwrap();
        assert_eq!(
            note_default(&read(&path).unwrap().unwrap()).unwrap(),
            NoteKind::Endnote
        );
        for invalid in [
            "broken = [",
            "notes = false",
            "[notes]\ndefault_kind = 'invalid'",
            "[notes]\ndefault_kind = 42",
        ] {
            std::fs::write(&path, invalid).unwrap();
            assert!(save_note_default_to(&path, NoteKind::Footnote).is_err());
            assert_eq!(std::fs::read_to_string(&path).unwrap(), invalid);
        }
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn preferences_round_trip_and_preserve_unknown_fields() {
        let directory =
            std::env::temp_dir().join(format!("infinite-settings-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("settings.toml");
        assert!(read(&path).unwrap().is_none());
        save_to(&path, true).unwrap();
        assert!(style(&read(&path).unwrap().unwrap()).unwrap());
        std::fs::write(&path, "custom = 42\n[appearance]\ndialog_style = 'b'\n").unwrap();
        save_to(&path, false).unwrap();
        let table = read(&path).unwrap().unwrap();
        assert!(!style(&table).unwrap());
        assert_eq!(table["custom"].as_integer(), Some(42));
        for invalid in ["broken = [", "[appearance]\ndialog_style = 'invalid'\n"] {
            std::fs::write(&path, invalid).unwrap();
            assert!(save_to(&path, true).is_err());
            assert_eq!(std::fs::read_to_string(&path).unwrap(), invalid);
        }
        std::fs::write(&path, "custom = 42\n[appearance]\ndialog_style = 'b'\n").unwrap();
        let selected = ThemeSettings {
            mode: ThemeMode::Dark,
            preset: ThemePreset::Forest,
            custom_color: "#1a6b51".into(),
        };
        save_theme_to(&path, &selected).unwrap();
        let table = read(&path).unwrap().unwrap();
        assert_eq!(theme(&table).unwrap(), selected);
        assert!(style(&table).unwrap());
        assert_eq!(table["custom"].as_integer(), Some(42));
        save_to(&path, false).unwrap();
        assert_eq!(theme(&read(&path).unwrap().unwrap()).unwrap(), selected);
        let invalid_theme = "[appearance]\ntheme_color = 'not-a-color'\n";
        std::fs::write(&path, invalid_theme).unwrap();
        assert!(save_theme_to(&path, &selected).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), invalid_theme);
        std::fs::remove_dir_all(directory).unwrap();
    }
}
