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
    let mut child = tokio::process::Command::new(executable(command)?)
        .args(args)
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
