import { node, button, field } from './ui.js';

export const reasoningEffortLabel = value => ({ auto: '自动', low: '低', medium: '中', high: '高' })[value] || value;

export function modelIds(response) {
  const data = Array.isArray(response) ? response : response?.data;
  if (!Array.isArray(data)) throw new Error('模型列表响应无效，服务需支持 GET /models');
  return [...new Set(data.map(item => typeof item === 'string' ? item : item?.id)
    .filter(id => typeof id === 'string' && id.trim() && id.length <= 2000))].sort((a, b) => a.localeCompare(b));
}

// This form owns unsaved values. Testing a connection never commits credentials.
export function createPluginSettings({ manifest, connections, onSave, onDelete }) {
  const config = connections.getConfig(manifest);
  const element = node('section', null, { class: 'plugin-settings', 'aria-label': '连接与插件设置' });
  element.hidden = true;
  const header = node('div', null, { class: 'plugin-settings-header' });
  header.append(node('div', null, { class: 'plugin-settings-title' }), button('关闭', () => { element.hidden = true; }));
  header.firstChild.append(node('strong', '连接与设置'), node('small', '配置服务、选择模型与管理 Agent 能力'));
  element.append(header);
  const notice = node('p', connections.warning || '', { role: 'status', 'aria-live': 'polite', class: 'plugin-settings-notice' });
  const settingInputs = new Map(), baseInputs = new Map(), keyInputs = new Map();
  const section = (title, hint, group = 'connections') => {
    const el = node('section', null, { class: 'plugin-settings-section', 'data-settings-group': group });
    el.append(node('h3', title)); if (hint) el.append(node('small', hint)); element.append(el); return el;
  };
  const nativeSearch = manifest.connections?.some(connection => connection.id === 'provider' && connection.routes.some(route => route.path === '/responses' && route.method === 'POST'));
  for (const connection of manifest.connections ?? []) {
    const box = section(connection.title, connection.id === 'search' ? (connections.hasKey(manifest.id, connection.id) ? '已配置 Tavily 搜索密钥。' : nativeSearch ? '可选 · 默认使用已有 AI API 原生联网搜索。仅选择 Tavily 时需要此密钥。' : '未配置 · 需要 Tavily API 密钥。') : '兼容 Chat Completions 的 HTTPS API，地址通常以 /v1 结尾。');
    const base = node('input', null, { type: 'url', autocomplete: 'off', 'data-connection': connection.id }); base.value = config.bases[connection.id];
    const key = node('input', null, { type: 'password', autocomplete: 'new-password', 'data-private': 'true' });
    key.placeholder = connections.hasKey(manifest.id, connection.id) ? '已保存 · 留空保留' : '粘贴 API 密钥或连接 JSON';
    const credential = node('div', null, { class: 'plugin-secret-input' });
    const reveal = button('显示', () => { key.type = key.type === 'password' ? 'text' : 'password'; reveal.textContent = key.type === 'password' ? '显示' : '隐藏'; reveal.setAttribute('aria-pressed', String(key.type === 'text')); });
    reveal.setAttribute('aria-label', `显示或隐藏 ${connection.title} 密钥`); credential.append(key, reveal);
    baseInputs.set(connection.id, base); keyInputs.set(connection.id, key);
    key.addEventListener('paste', event => {
      try {
        const imported = JSON.parse(event.clipboardData?.getData('text') || '');
        if (imported._type !== 'newapi_channel_conn' || typeof imported.key !== 'string' || typeof imported.url !== 'string') return;
        const url = new URL(imported.url); if (url.pathname === '/') url.pathname = new URL(connection.defaultBase).pathname;
        event.preventDefault(); base.value = url.href.replace(/\/+$/, ''); key.value = imported.key;
        base.dispatchEvent(new Event('input'));
      } catch { /* Plain key paste. */ }
    });
    box.append(field('API 地址', base), field(connection.id === 'search' ? 'Tavily API 密钥' : 'API 密钥', credential));
  }
  const models = section('模型', '从当前 API 获取全部模型；可搜索、选择，也可手动填写模型 ID。', 'models');
  let picker, modelInput, allModels = [], loading = false, stale = 0;
  const renderModels = () => {
    const query = picker.search.value.trim().toLowerCase(), selected = modelInput.value;
    const visible = allModels.filter(id => id.toLowerCase().includes(query));
    picker.list.replaceChildren(...visible.map(id => node('option', id, { value: id })));
    picker.list.value = selected;
    picker.count.textContent = `显示 ${visible.length} / ${allModels.length} 个模型`;
  };
  for (const spec of manifest.settings ?? []) {
    const el = spec.type === 'select' ? node('select') : node('input', null, { type: spec.type === 'boolean' ? 'checkbox' : 'text' });
    if (spec.type === 'select') for (const option of spec.options) el.append(node('option', spec.id === 'reasoning-effort' ? reasoningEffortLabel(option) : spec.id === 'search-backend' ? ({ provider: '现有 AI API（原生搜索）', tavily: 'Tavily' }[option] || option) : option, { value: option }));
    if (spec.type === 'boolean') el.checked = config.settings[spec.id]; else el.value = config.settings[spec.id];
    el.dataset.setting = spec.id; settingInputs.set(spec.id, { el, spec });
    if (spec.id === 'model' && baseInputs.has('provider')) {
      modelInput = el; models.append(field('当前模型 ID', el));
      const search = node('input', null, { type: 'search', placeholder: '搜索模型名称…', 'aria-label': '搜索 API 模型' });
      const list = node('select', null, { size: '7', 'aria-label': 'API 可用模型', class: 'plugin-model-list' });
      const count = node('small', '尚未获取模型列表'); picker = { search, list, count };
      const refresh = button('获取全部模型', async () => {
        if (loading) return;
        loading = true; refresh.disabled = true; refresh.textContent = '正在获取…'; notice.textContent = '';
        const version = stale;
        try {
          const response = await connections.request(manifest, { connection: 'provider', path: '/models', method: 'GET', body: null, session: null }, null,
            { base: baseInputs.get('provider').value.trim(), key: keyInputs.get('provider').value });
          if (version !== stale) { notice.textContent = '连接信息已变化，请重新获取模型'; return; }
          allModels = modelIds(response); renderModels(); notice.textContent = allModels.length ? `连接成功 · ${allModels.length} 个可用模型` : '连接成功，API 返回了空模型列表';
        } catch (error) { notice.textContent = error.message; }
        finally { loading = false; refresh.disabled = false; refresh.textContent = '刷新全部模型'; }
      });
      const invalidate = () => { stale++; allModels = []; renderModels(); notice.textContent = '连接信息已变化，请重新获取模型'; };
      baseInputs.get('provider').addEventListener('input', invalidate); keyInputs.get('provider').addEventListener('input', invalidate);
      search.addEventListener('input', renderModels); list.addEventListener('change', () => { if (list.value) modelInput.value = list.value; });
      models.append(refresh, search, list, count);
      // Fetch on opening when a saved credential exists, including via the model chip.
      element.loadModels = () => { if (!allModels.length && !loading && connections.hasKey(manifest.id, 'provider')) refresh.click(); };
    } else if (spec.id === 'reasoning-effort' && baseInputs.has('provider') && manifest.settings.some(item => item.id === 'model')) {
      models.append(field('思考强度（取决于模型支持）', el));
    } else {
      let box = element.querySelector('.plugin-capability-settings');
      if (!box) { box = section('Agent 能力', '选区随当前请求读取。文件工具使用桌面版资源管理器中打开的文件夹；Chat 只读，Agent 可写入。', 'capabilities'); box.classList.add('plugin-capability-settings'); }
      box.append(field(spec.title, el));
    }
  }
  if (!modelInput) models.remove();
  const tabs = node('nav', null, { class: 'plugin-settings-tabs', 'aria-label': '设置分类' });
  element.openTab = group => {
    for (const box of element.querySelectorAll('[data-settings-group]')) box.hidden = box.dataset.settingsGroup !== group;
    for (const tab of tabs.children) tab.setAttribute('aria-pressed', String(tab.dataset.group === group));
    element.scrollTop = 0;
    if (group === 'models') element.loadModels?.();
  };
  for (const [group, title] of [['connections', '服务连接'], ['models', '模型选择'], ['capabilities', 'Agent 能力']]) {
    if (!element.querySelector(`[data-settings-group="${group}"]`)) continue;
    const tab = button(title, () => element.openTab(group)); tab.dataset.group = group; tabs.append(tab);
  }
  header.append(tabs);
  element.openTab(tabs.firstChild?.dataset.group);
  const footer = node('div', null, { class: 'plugin-settings-footer' });
  const save = button('保存并应用', async () => {
    save.disabled = true; notice.textContent = '';
    try {
      const next = { settings: {}, bases: {} }, secrets = {};
      for (const [id, { el, spec }] of settingInputs) next.settings[id] = spec.type === 'boolean' ? el.checked : el.value.trim();
      if (modelInput && !next.settings.model) throw new Error('请选择或填写模型 ID');
      for (const [id, el] of baseInputs) next.bases[id] = el.value.trim();
      for (const [id, el] of keyInputs) if (el.value.trim()) secrets[id] = el.value;
      await connections.configure(manifest, next, secrets);
      for (const el of keyInputs.values()) { el.value = ''; el.type = 'password'; }
      await onSave();
    } catch (error) { notice.textContent = error.message; }
    finally { save.disabled = false; }
  });
  footer.append(save);
  if (keyInputs.size) footer.append(button('删除已保存密钥', async () => {
    try { await onDelete(); } catch (error) { notice.textContent = error.message; }
  }));
  element.append(notice, footer);
  return element;
}
