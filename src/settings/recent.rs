//! Local document paths only. Pinned entries survive history eviction and clearing.
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const LIMIT: usize = 20;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct History {
    pub pinned: Vec<PathBuf>,
    pub recent: Vec<PathBuf>,
}

impl History {
    fn load_from(path: &Path) -> Result<Self, String> {
        match super::read(path)? {
            None => Ok(Self::default()),
            Some(table) => table.try_into().map_err(|e: toml::de::Error| e.to_string()),
        }
    }

    pub fn load() -> Result<Self, String> {
        Self::load_from(&super::path()?.with_file_name("recent.toml"))
    }

    fn save_to(&self, path: &Path) -> Result<(), String> {
        let table = toml::Table::try_from(self).map_err(|e| e.to_string())?;
        super::write(path, &table)
    }

    pub fn save(&self) -> Result<(), String> {
        self.save_to(&super::path()?.with_file_name("recent.toml"))
    }

    pub fn remove(&mut self, path: &Path) {
        self.pinned.retain(|p| p != path);
        self.recent.retain(|p| p != path);
    }

    pub fn record(&mut self, path: &Path) {
        let Ok(path) = std::path::absolute(path) else {
            return;
        };
        if path.to_str().is_none() || self.pinned.contains(&path) {
            return;
        }
        self.remove(&path);
        self.recent.insert(0, path);
        self.recent.truncate(LIMIT);
    }

    pub fn toggle_pin(&mut self, path: &Path) {
        if self.pinned.iter().any(|p| p == path) {
            self.remove(path);
            self.record(path);
        } else {
            self.remove(path);
            self.pinned.insert(0, path.to_path_buf());
        }
    }

    pub fn rename(&mut self, old: &Path, new: &Path) {
        let (Ok(old), Ok(new)) = (std::path::absolute(old), std::path::absolute(new)) else {
            return;
        };
        if old == new || new.to_str().is_none() {
            return;
        }
        let pinned = self.pinned.contains(&old);
        self.remove(&old);
        if pinned && !self.pinned.contains(&new) {
            self.toggle_pin(&new);
        } else {
            self.record(&new);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newest_first_with_bounded_unique_paths() {
        let mut history = History::default();
        for i in 0..=LIMIT {
            history.record(Path::new(&format!("{i}.md")));
        }
        history.record(Path::new("./1.md"));
        assert_eq!(history.recent.len(), LIMIT);
        assert!(history.recent[0].ends_with("1.md"));
        assert!(history.recent[1].ends_with("20.md"));
        assert!(!history.recent.iter().any(|p| p.ends_with("0.md")));
    }

    #[test]
    fn pinned_documents_survive_rename_clear_and_restart() {
        let dir = std::env::temp_dir().join(format!("infinite-recent-{}", std::process::id()));
        let file = dir.join("recent.toml");
        let old = dir.join("草稿.ipkg");
        let new = dir.join("定稿.ipkg");
        let mut history = History::load_from(&file).unwrap();
        history.record(&old);
        history.toggle_pin(&old);
        history.record(&old);
        assert!(history.recent.is_empty());
        history.rename(&old, &new);
        history.record(&dir.join("other.md"));
        history.recent.clear();
        history.save_to(&file).unwrap();
        let mut loaded = History::load_from(&file).unwrap();
        assert_eq!(loaded.pinned, [new.clone()]);
        assert!(loaded.recent.is_empty());
        loaded.toggle_pin(&new);
        assert_eq!(loaded.recent, [new.clone()]);
        loaded.remove(&new);
        assert_eq!(loaded, History::default());
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
