import { node, button, field } from './ui.js';
import { LIMITS, compareVersions } from './manifest.js';
import { icon } from './icons.js';
export const PERMISSION_LABELS = { 'document.read': '读取选区或当前文档', 'document.propose': '提出修改建议（应用前需确认）', network: '连接配置的网络服务', storage: '保存插件独立数据', 'package.read': '读取当前文档包内的文件', 'package.write': '新增、修改和删除包内文件', 'files.read': '经授权读取文档包以外的文件', 'files.write': '在 Agent 模式创建或修改工作文件夹中的文本文件' };
export function createManager({ registry, host, catalog, safe, notify, openPanel, openSettings, changed }) {
  const element = node('div', null, { class: 'plugin-manager' });
  const searchBox = node('div', null, { class: 'plugin-manager-search' });
  const search = node('input', null, { type: 'search', placeholder: '搜索已安装插件', 'aria-label': '搜索已安装插件' });
  searchBox.append(icon('search', 15), search);
  const section = node('div', null, { class: 'plugin-installed-heading' });
  const listing = node('div', null, { class: 'plugin-installed-list' });
  const footer = node('div', null, { class: 'plugin-manager-footer' });
  const expanded = new Set();
  const upload = node('input', null, { type: 'file', accept: '.json,.infplugin,application/json', 'aria-label': '安装或更新插件包', hidden: 'true' });
  upload.addEventListener('change', () => safe(async () => {
    const file = upload.files?.[0]; if (!file) return;
    if (file.size > LIMITS.packageBytes) throw new Error('插件包超过大小限制');
    let pkg; try { pkg = JSON.parse(await file.text()); } catch { throw new Error('插件包不是有效 JSON'); }
    await registry.install(pkg); expanded.add(pkg.manifest.id); notify('已安装，启用后即可使用'); changed(); upload.value = '';
  }));
  footer.append(button('从本地安装插件…', () => upload.click()), upload);
  element.append(searchBox, section, listing, footer);
  search.addEventListener('input', draw);
  function draw() {
    const query = search.value.trim().toLowerCase();
    const entries = [...registry.entries].filter(([id, entry]) => `${id} ${entry.package.manifest.name} ${entry.package.manifest.description}`.toLowerCase().includes(query));
    section.replaceChildren(node('strong', '已安装'), node('span', String(entries.length), { class: 'plugin-count' }));
    listing.replaceChildren();
    if (registry.warning) listing.append(node('p', registry.warning, { class: 'plugin-manager-warning' }));
    for (const [id, entry] of entries) {
      const manifest = entry.package.manifest, card = node('article', null, { class: 'plugin-card', 'data-plugin': id });
      const badge = node('div', null, { class: 'plugin-package-icon' }); badge.append(icon(manifest.panels?.[0]?.icon, 28));
      const body = node('div', null, { class: 'plugin-package-info' });
      const title = button(manifest.name, () => { expanded.has(id) ? expanded.delete(id) : expanded.add(id); draw(); });
      title.className = 'plugin-package-title'; title.title = `${manifest.name} ${manifest.version}`;
      body.append(title, node('p', manifest.description, { class: 'plugin-package-description' }), node('small', entry.enabled ? '已启用' : '已禁用', { class: 'plugin-package-state' }));
      const actions = node('div', null, { class: 'plugin-package-actions' });
      const toggle = button(entry.enabled ? '禁用' : '启用', () => safe(() => { registry.enable(id, !entry.enabled); changed(); }));
      const settings = button('', () => { expanded.has(id) ? expanded.delete(id) : expanded.add(id); draw(); });
      settings.append(icon('settings', 16)); settings.title = `${manifest.name} 设置`; settings.setAttribute('aria-label', settings.title); settings.setAttribute('aria-expanded', String(expanded.has(id)));
      actions.append(toggle, settings);
      const update = catalog.get(id);
      if (update && compareVersions(update.manifest.version, manifest.version) > 0) actions.prepend(button(`更新至 ${update.manifest.version}`, () => safe(async () => { await registry.install(update); notify(registry.entries.get(id).enabled ? '插件已更新' : '插件已更新，启用后即可使用'); changed(); })));
      card.append(badge, body, actions);
      if (expanded.has(id)) {
        const details = node('div', null, { class: 'plugin-package-details' });
        details.append(node('small', `${id} · ${manifest.version}`));
        if (manifest.permissions.length) details.append(node('strong', '权限'));
        for (const permission of manifest.permissions) {
          const check = node('input', null, { type: 'checkbox' }); check.checked = entry.grants.includes(permission);
          check.addEventListener('change', () => safe(() => { registry.grant(id, permission, check.checked); changed(); }));
          details.append(field(PERMISSION_LABELS[permission], check));
        }
        for (const panel of manifest.panels ?? []) {
          const open = button(`打开：${panel.title}`, () => safe(() => openPanel(id, panel.id))); open.disabled = !entry.enabled; details.append(open);
        }
        if (manifest.connections?.length || manifest.settings?.length) details.append(button('连接与设置', () => safe(() => openSettings(id))));
        for (const command of manifest.commands ?? []) if (!command.panel && command.locations?.includes('menu')) {
          const run = button(command.title, () => safe(() => host.command(id, command.id))); run.disabled = !entry.enabled; details.append(run);
        }
        details.append(button('卸载', () => safe(async () => { await host.uninstall(id); expanded.delete(id); changed(); })));
        card.append(details);
      }
      listing.append(card);
    }
    if (!entries.length) listing.append(node('p', query ? '没有匹配的插件' : '尚未安装插件', { class: 'plugin-manager-empty' }));
    const available = [...catalog].filter(([id, pkg]) => !registry.entries.has(id) && (!query || `${id} ${pkg.manifest.name}`.toLowerCase().includes(query)));
    if (available.length) {
      listing.append(node('strong', '可安装', { class: 'plugin-available-heading' }));
      for (const [id, pkg] of available) listing.append(button(`安装 ${pkg.manifest.name}`, () => safe(async () => { await registry.install(pkg); expanded.add(id); changed(); })));
    }
  }
  return { element, draw, expand(id) { expanded.add(id); draw(); } };
}
