import test from 'node:test';
import assert from 'node:assert/strict';
import { runClaudeProcess } from './plugins/claude_agent.js';

function fake(events, sent) {
  return {
    spawnClaude(config, onMessage, onExit) {
      assert.equal(config.key, 'test-private-key');
      return {
        ready: Promise.resolve(),
        postMessage(message) {
          sent.push(message);
          if (message.kind === 'start') for (const event of events) onMessage(event);
          if (message.kind === 'cancel') onExit(new Error('stopped'));
        },
        dispose() { onExit(new Error('stopped')); },
      };
    },
  };
}
const config = { base: 'https://example.com/v1', key: 'test-private-key' };
const body = { model: 'claude-sonnet-4-6' };

test('Claude process forwards tools serially, redacts reflected credentials and returns final text', async () => {
  const sent = [], calls = [], progress = [];
  const native = fake([
    { kind: 'tool', id: '1', name: 'get_outline', args: { text: 'test-private-key' } },
    { kind: 'tool', id: '2', name: 'get_outline', args: {} },
    { kind: 'progress', update: { kind: 'text', content: 'test-private-key' } },
    { kind: 'done', content: 'test-private-key' },
  ], sent);
  const answer = await runClaudeProcess(native, config, body, {
    onTool: async call => { calls.push(call); return { headings: [] }; },
    onProgress: async update => { progress.push(update); },
  });
  assert.equal(answer, '[redacted]');
  assert.equal(calls[0].args.text, '[redacted]');
  assert.equal(progress[0].content, '[redacted]');
  assert.deepEqual(sent.filter(m => m.kind === 'result').map(m => m.id), ['1', '2']);
});

test('Claude process cancellation prevents queued tools and hides upstream error text', async () => {
  const controller = new AbortController(), sent = [];
  const native = fake([{ kind: 'tool', id: '1', name: 'get_outline', args: {} }, { kind: 'tool', id: '2', name: 'propose_edits', args: {} }], sent);
  const calls = [];
  await assert.rejects(runClaudeProcess(native, config, body, {
    signal: controller.signal,
    onTool: async call => { calls.push(call); controller.abort(); return {}; },
    onProgress: async () => {},
  }), /已停止/);
  assert.equal(calls.length, 1);
  await assert.rejects(runClaudeProcess(fake([{ kind: 'error', code: 'quota', message: 'test-private-key' }], []), config, body, {
    onTool: async () => {}, onProgress: async () => {},
  }), error => /额度不足/.test(error.message) && !error.message.includes(config.key));
});
