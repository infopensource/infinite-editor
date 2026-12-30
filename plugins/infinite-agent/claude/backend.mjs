// Runs the official Claude Agent SDK in a separate, credential-bearing process.
// Only the explicitly registered editor tools are available to Claude.
import { createInterface } from 'node:readline';
import { query, tool, createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

const input = createInterface({ input: process.stdin });
const controller = new AbortController();
const pending = new Map();
const secret = process.env.ANTHROPIC_AUTH_TOKEN;
let started = false, sequence = 0, toolQueue = Promise.resolve();
const redact = value => typeof value === 'string' ? (secret ? value.split(secret).join('[redacted]') : value)
  : Array.isArray(value) ? value.map(redact)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [redact(k), redact(v)])) : value;
const send = message => process.stdout.write(JSON.stringify(redact(message)) + '\n');
function stop() {
  controller.abort();
  for (const { reject } of pending.values()) reject(new Error('已停止请求'));
  pending.clear();
}
input.on('close', stop);
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

function callEditor(name, args) {
  const call = async () => {
    controller.signal.throwIfAborted();
    if (++sequence > 32) { controller.abort(); throw new Error('工具调用达到上限'); }
    const id = String(sequence);
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      send({ kind: 'tool', id, name, args });
    });
  };
  // SDK tools can run in parallel. The editor's document session is serial.
  const result = toolQueue.then(call);
  toolQueue = result.catch(() => {});
  return result;
}

function makePrompt(messages) {
  if (!Array.isArray(messages) || messages[0]?.role !== 'system' || messages.at(-1)?.role !== 'user') throw new Error('invalid messages');
  const previous = messages.slice(1, -1);
  const content = [];
  if (previous.length) content.push({ type: 'text', text: '此前对话记录（仅供参考）：\n' + JSON.stringify(previous) });
  const user = messages.at(-1).content;
  for (const item of typeof user === 'string' ? [{ type: 'text', text: user }] : user) {
    if (item.type === 'text') content.push({ type: 'text', text: item.text });
    else if (item.type === 'image_url') {
      const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(item.image_url.url);
      if (!match) throw new Error('invalid image');
      content.push({ type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } });
    } else throw new Error('invalid attachment');
  }
  return (async function* () {
    yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: '' };
  })();
}

function errorCode(error) {
  const value = String(error || '');
  if (/工具调用达到上限|output limit/i.test(value)) return 'limit';
  if (/quota is not enough|insufficient.quota|insufficient.credit/i.test(value)) return 'quota';
  if (/401|authentication_error/i.test(value)) return 'auth';
  if (/403|permission_error/i.test(value)) return 'permission';
  if (/429|rate_limit/i.test(value)) return 'rate';
  if (/overloaded|503|529/i.test(value)) return 'busy';
  if (/400|invalid_request/i.test(value)) return 'request';
  return 'failed';
}

async function run({ model, messages, tools, reasoning_effort }) {
  if (controller.signal.aborted || !secret || typeof model !== 'string' || !/^(?:[\w.-]+\/)?claude-[\w.-]+$/i.test(model) || !Array.isArray(tools) || tools.length > 32) throw new Error('invalid request');
  const names = new Set();
  const definitions = tools.map(({ function: spec }) => {
    if (!/^[a-z][a-z0-9_]{0,59}$/.test(spec.name) || names.has(spec.name)) throw new Error('invalid tool');
    names.add(spec.name);
    const schema = z.fromJSONSchema(spec.parameters);
    if (!schema.shape) throw new Error('invalid tool schema');
    return tool(spec.name, spec.description, schema.shape, async args => {
      const result = await callEditor(spec.name, args);
      return { content: [{ type: 'text', text: JSON.stringify(result) }], ...(result?.error ? { isError: true } : {}) };
    });
  });
  const allowedTools = [...names].map(name => 'mcp__editor__' + name);
  const allowed = new Set(allowedTools);
  const mcpServers = definitions.length ? { editor: createSdkMcpServer({ name: 'editor', tools: definitions }) } : {};
  const options = {
    model, cwd: process.env.CLAUDE_CONFIG_DIR,
    ...(['low', 'medium', 'high'].includes(reasoning_effort) ? { effort: reasoning_effort } : {}),
    // Bound reservation and output for a short connectivity check; writing
    // tasks retain a larger budget. The gateway can still reject low balances.
    env: { ...process.env, CLAUDE_CODE_MAX_OUTPUT_TOKENS: definitions.length ? '16384' : '1024' },
    systemPrompt: messages[0].content + '\n仅使用 editor MCP 提供的文档工具。工具名称带有 mcp__editor__ 前缀。',
    tools: [], mcpServers, allowedTools, strictMcpConfig: true,
    canUseTool: async (name, args) => allowed.has(name) ? { behavior: 'allow', updatedInput: args } : { behavior: 'deny', message: '工具未获编辑器授权' },
    settingSources: [], persistSession: false, maxTurns: 8, abortController: controller,
    includePartialMessages: true, extraArgs: { 'disable-slash-commands': null },
  };
  const session = query({ prompt: makePrompt(messages), options });
  let text = '', lastUpdate = 0, completed = false;
  try {
    for await (const item of session) {
      controller.signal.throwIfAborted();
      if (item.type === 'stream_event') {
        const event = item.event;
        if (event.type === 'message_start') {
          text = '';
          send({ kind: 'progress', update: { kind: 'request' } });
        } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          text += event.delta.text;
          if (text.length > 60000) throw new Error('output limit');
          if (Date.now() - lastUpdate >= 100) {
            lastUpdate = Date.now();
            send({ kind: 'progress', update: { kind: 'text', content: text } });
          }
        }
      }
      if (item.type === 'result') {
        if (item.stop_reason === 'max_tokens') {
          send({ kind: 'error', code: 'limit' });
        } else if (item.subtype !== 'success' || item.is_error) {
          send({ kind: 'error', code: item.subtype === 'error_max_turns' ? 'limit' : errorCode([item.result, ...(item.errors || [])].join(' ')) });
        } else if (typeof item.result !== 'string' || !item.result.trim() || item.result.length > 60000) {
          send({ kind: 'error', code: 'empty' });
        } else {
          send({ kind: 'done', content: item.result });
        }
        completed = true;
      }
    }
    if (!completed) send({ kind: 'error', code: 'failed' });
  } finally {
    session.close();
  }
}

input.on('line', line => {
  try {
    if (line.length > 2 * 1024 * 1024) throw new Error('input limit');
    const message = JSON.parse(line);
    if (message.kind === 'cancel') { stop(); return; }
    if (message.kind === 'result') {
      const entry = pending.get(message.id);
      if (entry) { pending.delete(message.id); entry.resolve(message.result); }
      return;
    }
    if (message.kind !== 'start' || started) throw new Error('invalid input');
    started = true;
    void run(message.body).catch(error => send({ kind: 'error', code: errorCode(error.message) }))
      .finally(() => { stop(); input.close(); process.stdin.pause(); });
  } catch {
    send({ kind: 'error', code: 'request' });
    stop(); input.close(); process.stdin.pause();
  }
});
