use dioxus::prelude::*;

#[component]
pub(crate) fn PluginHost(
    visible: bool,
    explorer: super::super::files::explorer::ExplorerState,
    current_file: ReadSignal<Option<std::path::PathBuf>>,
) -> Element {
    let package = use_context::<super::super::files::package::PackageSession>();
    #[cfg(feature = "desktop")]
    use_future(move || native_transport(explorer, current_file, package));
    #[cfg(not(feature = "desktop"))]
    use_future(move || package_transport(package));

    use_drop(|| {
        let _ = document::eval(
            "window.InfinitePlugins?.unmount(); window.InfinitePluginNative?.dispose?.(); window.InfinitePackage?.dispose?.();",
        );
    });

    rsx! {
        aside {
            id: "plugin-panel",
            class: "plugin-panel",
            hidden: !visible,
            aria_label: "插件管理与扩展侧栏",
            "data-packages": asset!("/assets/plugins", AssetOptions::folder()),
            onmounted: move |_| {
                let _ = document::eval(r#"
                    for (let attempt = 0; attempt < 100; attempt++) {
                        if (window.InfinitePlugins) { await window.InfinitePlugins.mount(); break; }
                        await new Promise(resolve => setTimeout(resolve, 50));
                    }
                "#);
            },
        }
    }
}

#[cfg(feature = "desktop")]
async fn native_transport(
    mut explorer: super::super::files::explorer::ExplorerState,
    current_file: ReadSignal<Option<std::path::PathBuf>>,
    package: super::super::files::package::PackageSession,
) {
    use dioxus::core::Task;
    use std::{cell::RefCell, collections::HashMap, rc::Rc};
    let tasks = Rc::new(RefCell::new(HashMap::<u64, Task>::new()));
    let processes = Rc::new(RefCell::new(HashMap::<
        u64,
        tokio::sync::mpsc::UnboundedSender<String>,
    >::new()));
    let mut channel = document::eval(include_str!("../../../../web/plugins/native_transport.js"));
    while let Ok(message) = channel.recv::<serde_json::Value>().await {
        let Some(id) = message.get("id").and_then(serde_json::Value::as_u64) else {
            if message["kind"] == "shutdown" {
                let _ = channel.send(serde_json::json!({ "shutdown": true }));
                break;
            }
            continue;
        };
        if message["kind"] == "cancel" {
            processes.borrow_mut().remove(&id);
            if let Some(task) = tasks.borrow_mut().remove(&id) {
                task.cancel();
            }
            continue;
        }
        if message["kind"] == "process-input" {
            if let Some(process) = message["process"].as_u64() {
                if let Some(sender) = processes.borrow().get(&process) {
                    let _ = sender.send(message["value"].to_string());
                }
            }
            continue;
        }
        if !matches!(
            message["kind"].as_str(),
            Some("request" | "credential" | "files" | "package" | "process")
        ) {
            continue;
        }
        if tasks.borrow().len() >= 4 || tasks.borrow().contains_key(&id) {
            let _ = channel.send(serde_json::json!({ "id": id, "error": "请求过多，请稍后重试" }));
            continue;
        }
        let pending = tasks.clone();
        let process_pending = processes.clone();
        let process_input = if message["kind"] == "process" {
            let (sender, receiver) = tokio::sync::mpsc::unbounded_channel();
            processes.borrow_mut().insert(id, sender);
            Some(receiver)
        } else {
            None
        };
        let task = spawn(async move {
            let result = if let Some(input) = process_input {
                super::process::run(&message, input, channel, id).await
            } else if message["kind"] == "credential" {
                let request = message.clone();
                super::super::platform::background::run(move || {
                    super::credentials::execute(&request)
                })
                .await
                .and_then(|result| result)
            } else if message["kind"] == "package" {
                let modifying = matches!(message["action"].as_str(), Some("write" | "delete"));
                let approved = !modifying
                    || message["approval"] == "auto"
                    || rfd::AsyncMessageDialog::new()
                        .set_title("包内文件修改")
                        .set_description(format!(
                            "{}：{}\n\n{}",
                            message["action"].as_str().unwrap_or(""),
                            message["path"].as_str().unwrap_or(""),
                            message["content"]
                                .as_str()
                                .unwrap_or("删除此文件")
                                .chars()
                                .take(2000)
                                .collect::<String>()
                        ))
                        .set_buttons(rfd::MessageButtons::OkCancel)
                        .show()
                        .await
                        == rfd::MessageDialogResult::Ok;
                if approved {
                    super::super::files::package::execute(package, &message)
                } else {
                    Ok(serde_json::json!({ "applied": false, "cancelled": true }))
                }
            } else if message["kind"] == "files" {
                let root = explorer.root.peek().clone();
                let current = current_file.peek().clone();
                let approved = message["action"] == "status"
                    || message["approval"] == "auto"
                    || rfd::AsyncMessageDialog::new()
                        .set_title("授权访问文档包以外的文件")
                        .set_description(format!(
                            "操作：{}\n工作文件夹：{}\n路径：{}\n\n{}",
                            message["action"].as_str().unwrap_or(""),
                            root.as_ref()
                                .map(|p| p.display().to_string())
                                .unwrap_or_default(),
                            message["path"].as_str().unwrap_or(""),
                            message["content"]
                                .as_str()
                                .unwrap_or("批准后才会读取文件或目录内容。")
                                .chars()
                                .take(2000)
                                .collect::<String>()
                        ))
                        .set_buttons(rfd::MessageButtons::OkCancel)
                        .show()
                        .await
                        == rfd::MessageDialogResult::Ok;
                if !approved {
                    let _ = channel.send(serde_json::json!({ "id": id, "value": { "applied": false, "cancelled": true } }));
                    pending.borrow_mut().remove(&id);
                    return;
                }
                if explorer.root.peek().as_ref() != root.as_ref()
                    || current_file.peek().as_ref() != current.as_ref()
                {
                    let _ = channel.send(serde_json::json!({ "id": id, "error": "工作文件夹或文档已切换，请重新请求" }));
                    pending.borrow_mut().remove(&id);
                    return;
                }
                let operation =
                    super::files::prepare(root.as_deref(), current.as_deref(), &message);
                match operation {
                    Err(error) => Err(error),
                    Ok(super::files::Operation::Result(value)) => Ok(value),
                    Ok(super::files::Operation::Write(write)) => {
                        if explorer.root.peek().as_ref() != root.as_ref()
                            || current_file.peek().as_ref() != current.as_ref()
                        {
                            Err("工作文件夹或当前文件已变化，请重新请求".into())
                        } else {
                            let result = write.apply();
                            if result.is_ok() {
                                explorer
                                    .refresh
                                    .with_mut(|value| *value = value.wrapping_add(1));
                            }
                            result
                        }
                    }
                }
            } else {
                native_request(&message, Some((channel, id))).await
            };
            let reply = match result {
                Ok(value) => serde_json::json!({ "id": id, "value": value }),
                Err(error) => serde_json::json!({ "id": id, "error": error }),
            };
            // Never log request bodies, credentials, URLs or reflected errors.
            let _ = channel.send(reply);
            pending.borrow_mut().remove(&id);
            process_pending.borrow_mut().remove(&id);
        });
        tasks.borrow_mut().insert(id, task);
    }
    for (_, task) in tasks.borrow_mut().drain() {
        task.cancel();
    }
    processes.borrow_mut().clear();
}

#[cfg(not(feature = "desktop"))]
async fn package_transport(package: super::super::files::package::PackageSession) {
    let mut channel = document::eval(include_str!("../../../../web/plugins/package_transport.js"));
    while let Ok(message) = channel.recv::<serde_json::Value>().await {
        if message["shutdown"] == true {
            let _ = channel.send(serde_json::json!({ "shutdown": true }));
            break;
        }
        let result = super::super::files::package::execute(package, &message);
        let reply = match result {
            Ok(value) => serde_json::json!({ "id": message["id"], "value": value }),
            Err(error) => serde_json::json!({ "id": message["id"], "error": error }),
        };
        let _ = channel.send(reply);
    }
}

#[cfg(feature = "desktop")]
fn validate_request(message: &serde_json::Value) -> Result<(url::Url, &str), String> {
    let url = message["url"]
        .as_str()
        .and_then(|value| url::Url::parse(value).ok())
        .ok_or("API 地址无效")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("仅允许不含凭据的 HTTPS 连接地址".into());
    }
    let key = message["key"]
        .as_str()
        .filter(|key| !key.trim().is_empty() && key.len() <= 1024 && !key.contains(['\r', '\n']))
        .ok_or("连接密钥无效")?;
    let method = message["method"].as_str().unwrap_or("");
    if !matches!(method, "GET" | "POST")
        || (method == "GET" && !message["body"].is_null())
        || serde_json::to_vec(&message["body"])
            .map_err(|_| "请求格式无效")?
            .len()
            > 600_000
    {
        return Err("请求格式无效或过大".into());
    }
    Ok((url, key))
}

// Proxy errors may echo credentials or document text. Return only local messages.
#[cfg(feature = "desktop")]
fn client_restriction(body: &[u8]) -> Option<&'static str> {
    let error: serde_json::Value = serde_json::from_slice(body).ok()?;
    let message = error.pointer("/error/message")?.as_str()?;
    (message.contains("请使用标准 Claude Code 客户端")
        || message.contains("Please use the standard Claude Code client"))
    .then_some("当前服务要求使用标准 Claude Code 客户端（HTTP 400）。请切换到支持第三方编辑器的 API 服务，或联系服务商。")
}

#[cfg(feature = "desktop")]
async fn native_request(
    message: &serde_json::Value,
    relay: Option<(document::Eval, u64)>,
) -> Result<serde_json::Value, String> {
    use base64::Engine;
    let (url, key) = validate_request(message)?;
    let streaming = message["stream"] == true;
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(if streaming {
            300
        } else {
            60
        }))
        .build()
        .map_err(|_| "无法创建安全网络连接")?;
    let request = if message["method"] == "GET" {
        client.get(url)
    } else {
        client.post(url).json(&message["body"])
    };
    let mut response = request.bearer_auth(key).send().await.map_err(|error| {
        if error.is_connect() {
            "无法连接 AI 服务，请检查网络和服务地址"
        } else if error.is_timeout() {
            "模型响应超时，请重试或缩小任务范围"
        } else {
            "AI 服务连接中断，请重试"
        }
    })?;
    if response.status() == reqwest::StatusCode::BAD_REQUEST {
        // Bound both time and memory before inspecting a gateway rejection.
        let read_error = async {
            let mut body = Vec::new();
            while let Some(chunk) = response.chunk().await.ok()? {
                if body.len() + chunk.len() > 8192 {
                    return None;
                }
                body.extend_from_slice(&chunk);
            }
            client_restriction(&body)
        };
        if let Ok(Some(reason)) =
            tokio::time::timeout(std::time::Duration::from_secs(2), read_error).await
        {
            return Err(reason.into());
        }
    }
    if !response.status().is_success() {
        return Err(format!(
            "API 请求失败（HTTP {}）",
            response.status().as_u16()
        ));
    }
    const MAX_RESPONSE: usize = 2 * 1024 * 1024;
    let mut bytes = Vec::new();
    let mut received = 0;
    while let Some(chunk) = tokio::time::timeout(
        std::time::Duration::from_secs(if streaming { 120 } else { 60 }),
        response.chunk(),
    )
    .await
    .map_err(|_| "模型响应等待超时，请重试")?
    .map_err(|error| {
        if error.is_timeout() {
            "读取模型响应超时，请重试"
        } else {
            "读取模型响应失败，请重试"
        }
    })? {
        received += chunk.len();
        if received > MAX_RESPONSE {
            return Err("API 响应超过大小限制".into());
        }
        if streaming {
            let (channel, id) = relay.ok_or("流式通道不可用")?;
            channel.send(serde_json::json!({ "id": id, "chunk": base64::engine::general_purpose::STANDARD.encode(&chunk) })).map_err(|_| "流式通道已关闭")?;
        } else {
            bytes.extend_from_slice(&chunk);
        }
    }
    if streaming {
        return Ok(serde_json::Value::Null);
    }
    serde_json::from_slice(&bytes).map_err(|_| "API 返回了无效 JSON".into())
}

#[cfg(all(test, feature = "desktop"))]
mod tests {
    use super::*;
    #[test]
    fn gateway_rejection_does_not_echo_private_data() {
        for message in [
            "请使用标准 Claude Code 客户端请求。private-key",
            "Please use the standard Claude Code client for requests. private-key",
        ] {
            let body = serde_json::json!({"error": {"message": message}}).to_string();
            let reason = client_restriction(body.as_bytes()).unwrap();
            assert!(reason.contains("Claude Code"));
            assert!(!reason.contains("private-key"));
        }
        assert!(client_restriction(br#"{"error":{"message":"invalid model"}}"#).is_none());
        assert!(client_restriction(b"invalid json").is_none());
    }

    #[test]
    fn native_bridge_rejects_insecure_urls_and_invalid_methods() {
        for url in [
            "http://example.com/inspect",
            "https://key@example.com/inspect",
            "https://example.com/inspect?key=secret",
            "file:///inspect",
            "https://example.com/inspect#fragment",
        ] {
            assert!(validate_request(
                &serde_json::json!({ "url": url, "key": "test", "method": "GET", "body": null })
            )
            .is_err());
        }
        assert!(validate_request(&serde_json::json!({ "url": "https://example.com/inspect", "key": "test", "method": "GET", "body": null })).is_ok());
        assert!(validate_request(&serde_json::json!({ "url": "https://example.com/inspect", "key": "test\r\nInjected: true", "body": null })).is_err());
    }
}
