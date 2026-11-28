//! Workspace-relative text operations. The native host owns the root and review.
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Component, Path, PathBuf};
const MAX: usize = 256_000;
fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn resolve(root: &Path, relative: &str) -> Result<PathBuf, String> {
    if relative.len() > 2000 || relative.contains(['\\', '\0']) {
        return Err("文件路径无效".into());
    }
    let mut target = root.to_path_buf();
    for part in Path::new(relative).components() {
        match part {
            Component::Normal(name) if name != ".git" => target.push(name),
            _ => return Err("路径必须位于工作文件夹内，不能包含 .. 或 .git".into()),
        }
        match std::fs::symlink_metadata(&target) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err("文件工具不访问符号链接".into())
            }
            Ok(_) => (),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(target)
}
fn read(path: &Path) -> Result<Option<String>, String> {
    match std::fs::metadata(path) {
        Ok(meta) if !meta.is_file() => return Err("只能读取普通文件".into()),
        Ok(_) => (),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.to_string()),
    }
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    if !file.metadata().map_err(|e| e.to_string())?.is_file() {
        return Err("只能读取普通文件".into());
    }
    use std::io::Read;
    let mut bytes = Vec::new();
    file.take(MAX as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > MAX || bytes.contains(&0) {
        return Err("仅支持不超过 256 KB 的 UTF-8 文本文件".into());
    }
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| "文件不是 UTF-8 文本".into())
}
pub(crate) enum Operation {
    Result(Value),
    Write(Write),
}
pub(crate) struct Write {
    root: PathBuf,
    relative: String,
    content: String,
    before: Option<String>,
}
impl Write {
    pub fn apply(self) -> Result<Value, String> {
        let path = resolve(&self.root, &self.relative)?;
        if read(&path)? != self.before {
            return Err("文件已改变，请重新读取后修改".into());
        }
        let parent = path.parent().ok_or("文件路径无效")?;
        if !parent.is_dir() {
            return Err("目标文件夹不存在，请选择已有文件夹".into());
        }
        // Create a unique sibling, then commit the complete text in one rename.
        use std::io::Write as _;
        let temporary = parent.join(format!(
            ".infinite-agent-{}-{}.tmp",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_err(|e| e.to_string())?
                .as_nanos()
        ));
        let result = (|| {
            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temporary)
                .map_err(|e| e.to_string())?;
            file.write_all(self.content.as_bytes())
                .and_then(|_| file.sync_all())
                .map_err(|e| e.to_string())?;
            if let Ok(meta) = std::fs::metadata(&path) {
                std::fs::set_permissions(&temporary, meta.permissions())
                    .map_err(|e| e.to_string())?;
            }
            resolve(&self.root, &self.relative)?;
            if read(&path)? != self.before {
                return Err("文件已改变，请重新读取后修改".into());
            }
            crate::storage::replace_file(&temporary, &path)?;
            Ok(
                json!({ "applied": true, "path": self.relative, "bytes": self.content.len(), "version": hash(self.content.as_bytes()) }),
            )
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(&temporary);
        }
        result
    }
}
pub(crate) fn prepare(
    root: Option<&Path>,
    current: Option<&Path>,
    message: &Value,
) -> Result<Operation, String> {
    let action = message["action"].as_str().ok_or("文件操作无效")?;
    let Some(root) = root else {
        if action == "status" {
            return Ok(Operation::Result(
                json!({ "available": false, "reason": "请先在资源管理器中打开工作文件夹" }),
            ));
        }
        return Err("请先在资源管理器中打开工作文件夹".into());
    };
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let workspace = hash(root.to_string_lossy().as_bytes());
    if action == "status" {
        return Ok(Operation::Result(
            json!({ "available": true, "root": root.file_name().unwrap_or(root.as_os_str()).to_string_lossy(), "workspace": workspace }),
        ));
    }
    if message["workspace"].as_str() != Some(&workspace) {
        return Err("工作文件夹已变化，请重新读取状态".into());
    }
    let relative = message["path"].as_str().ok_or("文件路径无效")?;
    let path = resolve(&root, relative)?;
    let result = match action {
        "list" => {
            let mut entries = Vec::new();
            for entry in std::fs::read_dir(path).map_err(|e| e.to_string())? {
                let entry = entry.map_err(|e| e.to_string())?;
                let kind = entry.file_type().map_err(|e| e.to_string())?;
                let name = entry.file_name().to_string_lossy().into_owned();
                if kind.is_symlink() || name == ".git" {
                    continue;
                }
                entries.push(json!({ "name": name, "directory": kind.is_dir() }));
                if entries.len() > 1000 {
                    return Err("目录项目超过 1000 个，请读取具体子目录".into());
                }
            }
            entries.sort_by_key(|entry| entry["name"].as_str().unwrap_or("").to_lowercase());
            json!({ "path": relative, "entries": entries })
        }
        "read" => {
            let content = read(&path)?.ok_or("文件不存在")?;
            let offset = message["offset"].as_u64().ok_or("读取偏移无效")? as usize;
            let length = message["length"]
                .as_u64()
                .filter(|n| (1..=16000).contains(n))
                .ok_or("读取长度无效")? as usize;
            let units: Vec<u16> = content.encode_utf16().collect();
            if offset > units.len() {
                return Err("读取偏移超出文件长度".into());
            }
            if offset < units.len() && (0xdc00..=0xdfff).contains(&units[offset]) {
                return Err("读取偏移不能拆分 Unicode 字符".into());
            }
            let mut end = (offset + length).min(units.len());
            if end < units.len() && (0xdc00..=0xdfff).contains(&units[end]) {
                end = if end - offset == 1 { end + 1 } else { end - 1 };
            }
            json!({ "path": relative, "content": String::from_utf16_lossy(&units[offset..end]), "offset": offset, "total": units.len(), "version": hash(content.as_bytes()) })
        }
        "write" => {
            if relative.is_empty() {
                return Err("请指定文件路径".into());
            }
            if current.and_then(|p| p.canonicalize().ok()).as_ref() == Some(&path) {
                return Err("当前打开的文件请使用文档修改工具编辑，避免覆盖未保存内容".into());
            }
            if matches!(
                path.extension().and_then(|s| s.to_str()),
                Some("ipkg" | "infdoc" | "idoc")
            ) {
                return Err("原生文档请在编辑器中修改，文件工具仅写入文本文件".into());
            }
            let content = message["content"]
                .as_str()
                .filter(|s| s.len() <= MAX && !s.contains('\0'))
                .ok_or("文本内容无效或超过 256 KB")?
                .to_string();
            let before = read(&path)?;
            let expected = before.as_ref().map(|s| hash(s.as_bytes()));
            if message.get("expected").is_none()
                || message["expected"].as_str() != expected.as_deref()
                || (expected.is_none() && !message["expected"].is_null())
            {
                return Err(
                    "文件已改变；覆盖已有文件前必须读取并提供 version，新建文件 expected 为 null"
                        .into(),
                );
            }
            return Ok(Operation::Write(Write {
                root,
                relative: relative.into(),
                content,
                before,
            }));
        }
        _ => return Err("未知文件操作".into()),
    };
    Ok(Operation::Result(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn workspace_text_operations_check_versions_paths_and_open_documents() {
        let root = std::env::temp_dir().join(format!(
            "infinite-agent-files-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let workspace = hash(root.to_string_lossy().as_bytes());
        let request = |action: &str, path: &str| json!({ "action": action, "path": path, "workspace": workspace, "offset": 0, "length": 16000 });
        let mut create = request("write", "note.md");
        create["content"] = json!("原文 😀");
        create["expected"] = Value::Null;
        let Operation::Write(write) = prepare(Some(&root), None, &create).unwrap() else {
            panic!()
        };
        assert_eq!(write.apply().unwrap()["applied"], true);
        assert!(prepare(Some(&root), None, &create).is_err());
        let Operation::Result(read) =
            prepare(Some(&root), None, &request("read", "note.md")).unwrap()
        else {
            panic!()
        };
        assert_eq!(read["content"], "原文 😀");
        assert_eq!(read["total"], 5);
        let mut segment = request("read", "note.md");
        segment["length"] = json!(4);
        let Operation::Result(part) = prepare(Some(&root), None, &segment).unwrap() else {
            panic!()
        };
        assert_eq!(part["content"], "原文 ");
        segment["offset"] = json!(3);
        segment["length"] = json!(1);
        let Operation::Result(part) = prepare(Some(&root), None, &segment).unwrap() else {
            panic!()
        };
        assert_eq!(part["content"], "😀");
        create["expected"] = read["version"].clone();
        create["content"] = json!("修改后的正文");
        assert!(prepare(Some(&root), Some(&root.join("note.md")), &create).is_err());
        let Operation::Write(pending) = prepare(Some(&root), None, &create).unwrap() else {
            panic!()
        };
        std::fs::write(root.join("note.md"), "其他程序的修改").unwrap();
        assert!(pending.apply().is_err());
        assert_eq!(
            std::fs::read_to_string(root.join("note.md")).unwrap(),
            "其他程序的修改"
        );
        for path in [
            "../outside",
            "/etc/passwd",
            ".git/config",
            "nested/../../outside",
            "a\\b",
        ] {
            assert!(
                prepare(Some(&root), None, &request("read", path)).is_err(),
                "{path}"
            );
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/tmp", root.join("link")).unwrap();
            assert!(prepare(Some(&root), None, &request("read", "link/a")).is_err());
        }
        let mut wrong = request("list", "");
        wrong["workspace"] = json!("different-root");
        assert!(prepare(Some(&root), None, &wrong).is_err());
        std::fs::write(root.join("binary"), b"binary\0content").unwrap();
        assert!(prepare(Some(&root), None, &request("read", "binary")).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}
