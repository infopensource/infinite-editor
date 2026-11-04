//! Secrets are stored in the operating system credential store, never in the
//! document, plugin package, WebView localStorage or application logs.
use serde_json::{Map, Value};
use std::sync::Mutex;
static ACCESS: Mutex<()> = Mutex::new(());
fn valid(value: &str, plugin: bool) -> bool {
    !value.is_empty()
        && value.len() <= if plugin { 98 } else { 96 }
        && value.bytes().all(|c| {
            c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-' || plugin && c == b'.'
        })
}
pub(super) fn execute(message: &Value) -> Result<Value, String> {
    let plugin = message["plugin"]
        .as_str()
        .filter(|s| valid(s, true))
        .ok_or("插件标识无效")?;
    let connection = message["connection"]
        .as_str()
        .filter(|s| valid(s, false))
        .ok_or("连接标识无效")?;
    let action = message["action"].as_str().unwrap_or("");
    if !matches!(action, "get" | "set" | "delete" | "delete-plugin") {
        return Err("凭据操作无效".into());
    }
    let _guard = ACCESS.lock().map_err(|_| "凭据存储繁忙")?;
    let entry = keyring::Entry::new("infinite-editor.plugins", plugin)
        .map_err(|_| "无法打开系统凭据存储")?;
    if action == "delete-plugin" {
        return match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(Value::Null),
            Err(_) => Err("无法删除插件凭据，请解锁系统密钥环后重试".into()),
        };
    }
    let mut values: Map<String, Value> = match entry.get_password() {
        Ok(source) => serde_json::from_str(&source).map_err(|_| "已保存的连接凭据无效")?,
        Err(keyring::Error::NoEntry) => Map::new(),
        Err(_) => return Err("系统凭据库不可用或已锁定，请解锁系统密钥环后重试".into()),
    };
    if action == "get" {
        return Ok(values.get(connection).cloned().unwrap_or(Value::Null));
    }
    if action == "set" {
        let key = message["key"]
            .as_str()
            .filter(|s| !s.trim().is_empty() && s.len() <= 1024 && !s.contains(['\r', '\n']))
            .ok_or("连接密钥无效")?;
        values.insert(connection.into(), Value::String(key.trim().into()));
    } else {
        values.remove(connection);
    }
    if values.is_empty() {
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(_) => return Err("无法删除已保存的凭据".into()),
        }
    } else {
        entry
            .set_password(&serde_json::to_string(&values).map_err(|_| "凭据格式无效")?)
            .map_err(|_| "无法保存到系统凭据库，请解锁系统密钥环后重试")?;
    }
    Ok(Value::Null)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_foreign_names_and_invalid_actions_before_accessing_the_os_store() {
        for plugin in ["../../private", "", "key\nvalue", "A"] {
            assert!(execute(
                &serde_json::json!({"plugin":plugin,"connection":"provider","action":"get"})
            )
            .is_err());
        }
        assert!(execute(
            &serde_json::json!({"plugin":"infinite.ai","connection":"provider","action":"list"})
        )
        .is_err());
    }

    #[test]
    #[ignore = "requires an unlocked operating system credential store"]
    fn credential_round_trip_in_os_store() {
        let plugin = format!("test.credentials-{}", std::process::id());
        struct Cleanup(String);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                for connection in ["provider", "other"] {
                    let _ = execute(
                        &serde_json::json!({"plugin":self.0,"connection":connection,"action":"delete"}),
                    );
                }
            }
        }
        let _cleanup = Cleanup(plugin.clone());
        let request = |action: &str, connection: &str, key: &str| serde_json::json!({"plugin":plugin,"connection":connection,"action":action,"key":key});
        execute(&request("set", "provider", "regression-test-only")).unwrap();
        execute(&request("set", "other", "another-test-value")).unwrap();
        assert_eq!(
            execute(&request("get", "provider", "")).unwrap(),
            "regression-test-only"
        );
        execute(&request("delete", "provider", "")).unwrap();
        assert_eq!(
            execute(&request("get", "provider", "")).unwrap(),
            Value::Null
        );
        assert_eq!(
            execute(&request("get", "other", "")).unwrap(),
            "another-test-value"
        );
    }
}
