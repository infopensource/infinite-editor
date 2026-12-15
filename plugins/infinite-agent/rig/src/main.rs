use std::collections::{BTreeMap, BTreeSet};
use std::io::{self, BufRead, Read, Write};
use std::iter;

use rig_agent::run::{
    AgentRun, AgentRunStep, InvalidToolCallAction, ModelTurn, ModelTurnOutcome, PendingToolCall,
    policy::TurnPolicy,
};
use rig_core::message::{
    AssistantContent, AssistantMessage, Message, ToolCall, ToolChoice, ToolFunction, ToolName,
    UserContent,
};
use rig_core::tool::{ToolOutput, ToolResult};
use serde::Deserialize;
use serde_json::{Value, json};

const MAX_FRAME: u64 = 1024 * 1024;
const MAX_TURNS: usize = 8;
const MAX_CALLS: usize = 32;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
struct Request {
    id: u64,
    method: String,
    #[serde(default)]
    params: Vec<Value>,
}

#[derive(Deserialize)]
struct Call {
    id: String,
    function: Function,
}

#[derive(Deserialize)]
struct Function {
    name: String,
    arguments: String,
}

struct Run {
    agent: AgentRun,
    tools: BTreeSet<String>,
    pending: Vec<PendingToolCall>,
    // The request prefix lives in the editor. The first (local) message is
    // only a placeholder to initialize Rig and never leaves this process.
    sent: usize,
    calls: usize,
    bytes: usize,
}

impl Run {
    fn new(tools: BTreeSet<String>) -> Result<Self> {
        if tools.len() > MAX_CALLS || tools.iter().any(|name| name.is_empty() || name.len() > 60) {
            return Err("工具列表无效".into());
        }
        Ok(Self {
            agent: AgentRun::new("editor").max_turns(MAX_TURNS),
            tools,
            pending: Vec::new(),
            sent: 1,
            calls: 0,
            bytes: 0,
        })
    }

    fn reserve(&mut self, size: usize) -> Result<()> {
        self.bytes += size;
        if self.bytes > MAX_FRAME as usize {
            return Err("本轮模型和工具结果太长，请缩小任务范围".into());
        }
        Ok(())
    }

    fn step(&mut self) -> Result<Value> {
        Ok(match self.agent.next_step()? {
            AgentRunStep::CallModel {
                prompt,
                history,
                turn,
            } => {
                let messages = history.iter().chain(iter::once(&prompt));
                let mut tail = Vec::new();
                for message in messages.skip(self.sent) {
                    append_message(message, &mut tail)?;
                }
                self.sent = history.len() + 1;
                json!({ "kind": "model", "turn": turn, "messages": tail })
            }
            AgentRunStep::CallTools { calls } => {
                let pending: Vec<_> = calls
                    .iter()
                    .map(|call| match call {
                        PendingToolCall::Execute(call) => {
                            Ok(json!({ "id": call.id().to_string(), "execute": true }))
                        }
                        PendingToolCall::Malformed(call) => {
                            Ok(json!({ "id": call.id().to_string(), "execute": false }))
                        }
                        _ => Err("未知工具调用状态"),
                    })
                    .collect::<std::result::Result<_, _>>()?;
                self.pending = calls;
                json!({ "kind": "tools", "calls": pending })
            }
            AgentRunStep::Done(response) => json!({ "kind": "done", "content": response.output() }),
        })
    }

    fn model(&mut self, content: String, calls: Vec<Call>, finishing: bool) -> Result<Value> {
        self.calls += calls.len();
        if self.calls > MAX_CALLS {
            return Err("工具调用达到上限，请缩小任务范围".into());
        }
        if finishing && !calls.is_empty() {
            return Err("模型未能结束工具调用，请缩小任务范围后重试".into());
        }
        self.reserve(
            content.len()
                + calls
                    .iter()
                    .map(|call| {
                        call.id.len() + call.function.name.len() + call.function.arguments.len()
                    })
                    .sum::<usize>(),
        )?;
        let mut choice = Vec::new();
        if !content.is_empty() {
            choice.push(AssistantContent::text(content));
        }
        let mut ids = BTreeSet::new();
        for call in calls {
            if call.id.is_empty() || call.id.len() > 800 || !ids.insert(call.id.clone()) {
                return Err("服务返回的工具调用标识无效".into());
            }
            let function =
                ToolFunction::parse(ToolName::new(call.function.name)?, &call.function.arguments);
            choice.push(AssistantContent::ToolCall(ToolCall::from_wire(
                call.id, function,
            )));
        }
        let tool_choice = if finishing {
            ToolChoice::None
        } else {
            ToolChoice::Auto
        };
        let policy = TurnPolicy::new(self.tools.clone(), Some(tool_choice), None)?;
        let turn = ModelTurn::new(
            AssistantMessage::default(),
            choice,
            Default::default(),
            policy,
            Value::Null,
        );
        let mut outcome = self.agent.model_response(turn)?;
        while matches!(outcome, ModelTurnOutcome::NeedsResolution(_)) {
            let error = json!({ "error": "此模式无权调用该工具" }).to_string();
            outcome = self
                .agent
                .resolve_invalid_tool_call(InvalidToolCallAction::skip(error))?;
        }
        self.step()
    }

    fn results(&mut self, mut results: BTreeMap<String, String>) -> Result<Value> {
        self.reserve(results.values().map(String::len).sum())?;
        let mut answers = Vec::with_capacity(self.pending.len());
        for call in std::mem::take(&mut self.pending) {
            let id = match &call {
                PendingToolCall::Execute(call) => call.id(),
                PendingToolCall::Malformed(call) => call.id(),
                _ => return Err("未知工具调用状态".into()),
            };
            let result = results.remove(&id.to_string()).ok_or("工具结果缺失")?;
            let answer = match call {
                PendingToolCall::Execute(call) => {
                    call.answer(ToolResult::success(ToolOutput::text(result)))
                }
                PendingToolCall::Malformed(call) => {
                    call.answer(Some(InvalidToolCallAction::retry(result)))
                }
                _ => return Err("未知工具调用状态".into()),
            };
            answers.push(answer);
        }
        if !results.is_empty() {
            return Err("收到多余的工具结果".into());
        }
        self.agent.answer_all(answers)?;
        self.step()
    }
}

fn append_message(message: &Message, out: &mut Vec<Value>) -> Result<()> {
    match message {
        Message::Assistant(message) => {
            let text = message.text();
            let calls: Vec<_> = message.tool_calls().map(|call| {
                json!({ "id": call.id.to_string(), "type": "function", "function": {
                    "name": call.function.name.as_str(), "arguments": call.function.raw_arguments()
                }})
            }).collect();
            let mut wire =
                json!({ "role": "assistant", "content": (!text.is_empty()).then_some(text) });
            if !calls.is_empty() {
                wire["tool_calls"] = json!(calls);
            }
            out.push(wire);
        }
        Message::User { content } => {
            for item in content {
                match item {
                    UserContent::ToolResult(result) => {
                        let text: String = result
                            .content
                            .iter()
                            .filter_map(|part| part.as_text())
                            .collect();
                        out.push(json!({ "role": "tool", "tool_call_id": result.call.to_string(), "content": text }));
                    }
                    UserContent::Text(text) => {
                        out.push(json!({ "role": "user", "content": text.text() }))
                    }
                    _ => return Err("未知工具结果类型".into()),
                }
            }
        }
        Message::System { content } => out.push(json!({ "role": "system", "content": content })),
    }
    Ok(())
}

fn dispatch(state: &mut Option<Run>, method: &str, params: Vec<Value>) -> Result<Value> {
    match method {
        "activate" => Ok(json!({ "protocol": 1 })),
        "agent.start" if state.is_none() => {
            let (tools,): (BTreeSet<String>,) = serde_json::from_value(Value::Array(params))?;
            let mut run = Run::new(tools)?;
            let step = run.step()?;
            *state = Some(run);
            Ok(step)
        }
        "agent.model" => {
            let (content, calls, finishing) = serde_json::from_value(Value::Array(params))?;
            state
                .as_mut()
                .ok_or("任务尚未开始")?
                .model(content, calls, finishing)
        }
        "agent.results" => {
            let (results,) = serde_json::from_value(Value::Array(params))?;
            state.as_mut().ok_or("任务尚未开始")?.results(results)
        }
        _ => Err("后台方法无效".into()),
    }
}

fn main() -> Result<()> {
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    let mut buffer = Vec::new();
    let mut run = None;
    loop {
        buffer.clear();
        if (&mut input)
            .take(MAX_FRAME + 1)
            .read_until(b'\n', &mut buffer)?
            == 0
        {
            return Ok(());
        }
        if buffer.len() as u64 > MAX_FRAME {
            return Err("后台消息超过大小限制".into());
        }
        let request: Request = serde_json::from_slice(&buffer)?;
        let result = dispatch(&mut run, &request.method, request.params);
        let response = match result {
            Ok(value) => json!({ "jsonrpc": "2.0", "id": request.id, "result": value }),
            Err(error) => {
                run = None;
                json!({ "jsonrpc": "2.0", "id": request.id, "error": { "code": -32000, "message": error.to_string() } })
            }
        };
        serde_json::to_writer(&mut output, &response)?;
        writeln!(output)?;
        output.flush()?;
    }
}
