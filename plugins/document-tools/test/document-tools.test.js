import test from 'node:test';
import assert from 'node:assert/strict';
import { activate, deactivate } from '../src/index.js';

async function setup(markdown) {
  const commands = new Map(), actions = new Map(), events = new Map();
  const reads = [], proposals = [], notifications = [], renders = [];
  const sdk = {
    document: {
      open: async () => ({ id: 'authorized', length: markdown.length }),
      read: async (...args) => { reads.push(args); return { markdown: markdown.slice(args[1], args[1] + args[2]) }; },
      outline: async () => ({ headings: [{ level: 1, title: '标题' }] }),
      propose: async (...args) => { proposals.push(args); },
    },
    commands: { registerCommand: (id, action) => commands.set(id, action) },
    ui: {
      render: async (panel, tree) => { renders.push({ panel, tree }); },
      onAction: (id, action) => actions.set(id, action),
      notify: async message => { notifications.push(message); },
    },
    events: { on: (id, action) => events.set(id, action) },
  };
  await activate({ api: sdk, subscriptions: [] });
  return { commands, actions, events, reads, proposals, notifications, renders };
}

test('statistics read the public document session in bounded chunks and update after changes', async () => {
  const markdown = '# 标题\n' + '😀正文'.repeat(5000);
  const h = await setup(markdown);
  await h.commands.get('inspect')();
  assert.equal(h.renders.at(-1).panel, 'tools');
  assert.match(h.renders.at(-1).tree.children[0].text, /# 标题/);
  assert.ok(h.renders.at(-1).tree.children[0].text.includes(`字符：${Array.from(markdown).length}`));
  assert.equal(h.reads.length, Math.ceil(markdown.length / 16000));
  assert.ok(h.reads.every(([id, , length]) => id === 'authorized' && length === 16000));
  await h.events.get('document.changed')();
  assert.match(h.renders.at(-1).tree.children[0].text, /文档已改变/);
  deactivate();
});

test('trim proposes single trailing whitespace removal while preserving Markdown hard breaks', async () => {
  const before = '单空格 \n硬换行  \n制表符\t\n正文';
  const after = '单空格\n硬换行  \n制表符\n正文';
  const h = await setup(before);
  await h.actions.get('trim')();
  assert.equal(h.proposals.length, 1);
  assert.equal(h.proposals[0][0], 'authorized');
  assert.deepEqual(h.proposals[0][2], [{ before, after }]);
  assert.match(h.notifications.at(-1), /等待宿主审阅/);
  deactivate();
});

test('unchanged text produces no edit proposal', async () => {
  const h = await setup('正文\n硬换行  \n');
  await h.commands.get('trim')();
  assert.equal(h.proposals.length, 0);
  assert.match(h.notifications.at(-1), /没有需要清理/);
  deactivate();
});

test('oversized authorized scopes are rejected before reading document content', async () => {
  const h = await setup('x'.repeat(100001));
  await assert.rejects(h.commands.get('inspect')(), /范围过大/);
  assert.equal(h.reads.length, 0);
  deactivate();
});
