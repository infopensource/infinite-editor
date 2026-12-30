//! Language-independent extension backends using JSON lines over stdin/stdout.
use dioxus::prelude::document;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

struct Writer(tokio::task::JoinHandle<Result<(), String>>);
impl Drop for Writer {
    fn drop(&mut self) {
        self.0.abort();
    }
}

fn executable(command: &str) -> Result<PathBuf, String> {
    let Some(name) = command.strip_prefix("app:") else {
        return Ok(command.into());
    };
    if name.is_empty()
        || !name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err("应用内后台程序名称无效".into());
    }
    let app = std::env::current_exe().map_err(|error| error.to_string())?;
    Ok(app.with_file_name(format!("{name}{}", std::env::consts::EXE_SUFFIX)))
}

// The credential-bearing SDK process is a fixed application backend. Other
// process.connect callers continue to use the unmodified generic launch path.
fn claude_endpoint(value: &str) -> Result<url::Url, String> {
    let mut base = url::Url::parse(value).map_err(|_| "Claude API 地址无效")?;
    if base.scheme() != "https"
        || !base.username().is_empty()
        || base.password().is_some()
        || base.query().is_some()
        || base.fragment().is_some()
    {
        return Err("Claude API 地址必须为不含凭据的 HTTPS 地址".into());
    }
    let path = base.path().trim_end_matches('/');
    if let Some(parent) = path.strip_suffix("/v1") {
        let parent = parent.to_owned();
        base.set_path(&parent);
    }
    Ok(base)
}

fn claude_command(
    config: &Value,
    directory: &std::path::Path,
) -> Result<tokio::process::Command, String> {
    let base = claude_endpoint(config["base"].as_str().unwrap_or(""))?;
    let key = config["key"]
        .as_str()
        .filter(|key| !key.trim().is_empty() && key.len() <= 1024 && !key.contains(['\r', '\n']))
        .ok_or("请填写有效的 Claude 连接密钥")?;
    let app = std::env::current_exe().map_err(|_| "无法定位 Claude 后台")?;
    let installed = app
        .with_file_name("infinite-agent-claude")
        .join("backend.mjs");
    let development =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("plugins/infinite-agent/claude/backend.mjs");
    let script = if installed.is_file() {
        installed
    } else if cfg!(debug_assertions) && development.is_file() {
        development
    } else {
        return Err("Claude Agent 后台未安装，请安装 infinite-agent-claude 运行目录".into());
    };
    if !script.parent().is_some_and(|p| {
        p.join("node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs")
            .is_file()
    }) {
        return Err("Claude Agent SDK 未安装，请安装 Claude 后台依赖".into());
    }
    let mut command = tokio::process::Command::new("node");
    command.arg(script).current_dir(directory).env_clear();
    // Retain OS/runtime and certificate configuration without inheriting any
    // unrelated API keys, Claude hooks or Node preload settings.
    for name in [
        "PATH",
        "SystemRoot",
        "WINDIR",
        "TEMP",
        "TMP",
        "TMPDIR",
        "LANG",
        "LC_ALL",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "NO_PROXY",
    ] {
        if let Some(value) = std::env::var_os(name) {
            command.env(name, value);
        }
    }
    command
        .env("ANTHROPIC_BASE_URL", base.as_str().trim_end_matches('/'))
        .env("ANTHROPIC_AUTH_TOKEN", key)
        .env("HOME", directory)
        .env("USERPROFILE", directory)
        .env("APPDATA", directory)
        .env("CLAUDE_CONFIG_DIR", directory)
        .env(
            "CLAUDE_AGENT_SDK_CLIENT_APP",
            concat!("infinite-editor/", env!("CARGO_PKG_VERSION")),
        )
        .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
        .env("DISABLE_TELEMETRY", "1")
        .env("DISABLE_ERROR_REPORTING", "1")
        .env("DISABLE_AUTOUPDATER", "1");
    Ok(command)
}

pub(crate) async fn run(
    message: &Value,
    input: tokio::sync::mpsc::UnboundedReceiver<String>,
    channel: document::Eval,
    id: u64,
) -> Result<Value, String> {
    exchange(message, input, |event| {
        channel
            .send(json!({ "id": id, "event": event }))
            .map_err(|_| "插件通道已关闭".into())
    })
    .await
}

async fn exchange(
    message: &Value,
    mut input: tokio::sync::mpsc::UnboundedReceiver<String>,
    mut emit: impl FnMut(Value) -> Result<(), String>,
) -> Result<Value, String> {
    let command = message["command"].as_str().ok_or("缺少后台程序名称")?;
    if command.is_empty() || command.len() > 4096 {
        return Err("后台程序名称无效".into());
    }
    let args = message["args"].as_array().ok_or("后台程序参数无效")?;
    let args: Vec<&str> = args
        .iter()
        .map(|arg| arg.as_str().ok_or("后台程序参数必须为字符串"))
        .collect::<Result<_, _>>()?;
    let directory = if command == "app:infinite-agent-claude" && message["claude"].is_object() {
        if !args.is_empty() {
            return Err("Claude 后台参数无效".into());
        }
        Some(tempfile::tempdir().map_err(|_| "无法创建 Claude 临时工作目录")?)
    } else {
        None
    };
    let mut launch = if let Some(directory) = &directory {
        claude_command(&message["claude"], directory.path())?
    } else {
        let mut launch = tokio::process::Command::new(executable(command)?);
        launch.args(args);
        launch
    };
    let mut child = launch
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| format!("无法启动插件后台程序：{error}"))?;
    let mut stdin = child.stdin.take().ok_or("后台程序输入不可用")?;
    let stdout = child.stdout.take().ok_or("后台程序输出不可用")?;
    let _writer = Writer(tokio::spawn(async move {
        while let Some(value) = input.recv().await {
            stdin
                .write_all(value.as_bytes())
                .await
                .map_err(|error| error.to_string())?;
            stdin
                .write_all(b"\n")
                .await
                .map_err(|error| error.to_string())?;
            stdin.flush().await.map_err(|error| error.to_string())?;
        }
        Ok(())
    }));
    emit(json!({ "ready": true }))?;
    let mut lines = BufReader::new(stdout).lines();
    while let Some(line) = lines.next_line().await.map_err(|error| error.to_string())? {
        if line.len() > 2 * 1024 * 1024 {
            return Err("后台程序单条消息过大".into());
        }
        let value: Value = serde_json::from_str(&line).map_err(|_| "后台程序必须输出逐行 JSON")?;
        emit(json!({ "message": value }))?;
    }
    let status = child.wait().await.map_err(|error| error.to_string())?;
    if !status.success() {
        return Err(format!("插件后台程序退出：{status}"));
    }
    Ok(Value::Null)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn claude_endpoint_preserves_the_configured_service_and_rejects_credentials() {
        assert_eq!(
            claude_endpoint("https://example.com/v1").unwrap().as_str(),
            "https://example.com/"
        );
        assert_eq!(
            claude_endpoint("https://example.com/gateway/v1/")
                .unwrap()
                .as_str(),
            "https://example.com/gateway"
        );
        for invalid in [
            "http://example.com/v1",
            "https://user:secret@example.com/v1",
            "https://example.com/v1?key=secret",
            "https://example.com/v1#fragment",
        ] {
            assert!(claude_endpoint(invalid).is_err());
        }
    }

    #[test]
    fn native_backend_exchanges_json_lines_and_reports_start_failure() {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
            let (sender, receiver) = tokio::sync::mpsc::unbounded_channel();
            sender.send("{\"hello\":\"中文😀\"}".into()).unwrap();
            drop(sender);
            let mut events = Vec::new();
            exchange(&json!({ "command": "sh", "args": ["-c", "read line; printf '%s\\n' \"$line\""] }), receiver, |value| { events.push(value); Ok(()) }).await.unwrap();
            assert_eq!(events, vec![json!({"ready":true}), json!({"message":{"hello":"中文😀"}})]);
            let (_, receiver) = tokio::sync::mpsc::unbounded_channel();
            assert!(exchange(&json!({"command":"/nonexistent/infinite-backend", "args":[]}), receiver, |_| Ok(())).await.is_err());
        });
    }
}
