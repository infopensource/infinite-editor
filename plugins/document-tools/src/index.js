import { definePlugin } from '@infinite-editor/plugin-sdk';
let sdk, report = '读取授权范围内的正文，统计文本并显示标题结构。';
async function render() {
  await sdk.ui.render('tools', { type: 'stack', children: [
    { type: 'text', text: report },
    { type: 'button', text: '统计与大纲', action: 'inspect' },
    { type: 'button', text: '提出行尾空白清理', action: 'trim' },
  ] });
}
async function readAll() {
  const session = await sdk.document.open();
  if (session.length > 100000) throw new Error('范围过大，请缩小至 100000 字符以内');
  let markdown = '';
  for (let offset = 0; offset < session.length; offset += 16000) markdown += (await sdk.document.read(session.id, offset, 16000)).markdown;
  return { session, markdown };
}
async function inspect() {
  const { session, markdown } = await readAll(), outline = await sdk.document.outline(session.id);
  report = `字符：${Array.from(markdown).length}；行数：${markdown.split('\n').length}；标题：${outline.headings.length}\n`
    + outline.headings.map(h => `${'#'.repeat(h.level)} ${h.title}`).join('\n');
  await render();
}
async function trim() {
  const { session, markdown } = await readAll();
  // Preserve Markdown hard breaks (two or more trailing spaces).
  const next = markdown.replace(/(?<=\S)[\t ](?=\r?$)/gm, '');
  if (next === markdown) { await sdk.ui.notify('没有需要清理的单个行尾空白'); return; }
  await sdk.document.propose(session.id, '清理单个行尾空白，保留 Markdown 硬换行', [{ before: markdown, after: next }]);
  await sdk.ui.notify('修改建议已提交，等待宿主审阅确认');
}
export const activate = definePlugin(async api => {
  sdk = api;
  sdk.commands.register('inspect', inspect); sdk.commands.register('trim', trim);
  sdk.ui.onAction('inspect', inspect); sdk.ui.onAction('trim', trim);
  sdk.events.on('document.changed', async () => { report = '文档已改变，请重新统计。'; await render(); });
  await render();
});
export function deactivate() { report = ''; }
