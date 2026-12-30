import { node, button } from './ui.js';
import { createChangeDiff } from '../changes/diff_view.js';
export { diffLines } from '../changes/diff_view.js';
export function createReviewRenderer(root, host, safe, slots = () => []) {
  let owner, cards = new Map();
  const status = item => ({ applied: item.automatic ? '已自动应用' : '已应用', undone: '已撤销', discarded: '已放弃', stale: '已过期' }[item.status] || '待审阅');
  return (plugin, state) => {
    if (owner !== plugin) { root.replaceChildren(); for (const card of cards.values()) card.element.remove(); cards.clear(); owner = plugin; }
    const anchors = new Map([...slots()].map(slot => [slot.dataset.changeSet, slot]));
    const entries = anchors.size && host.changes
      ? [...anchors.keys()].map(id => [id, host.changes.get(id)]).filter(([, item]) => item?.owner === plugin)
      : plugin ? [...state.reviews, ...state.proposals] : [];
    // Message cards are paginated/limited. An unanchored pending proposal
    // must still be visible for review, never silently hidden.
    if (anchors.size && plugin) {
      const displayed = new Set(entries.map(([id]) => id));
      for (const [id, proposal] of state.proposals) if (!displayed.has(id)) entries.push([id, host.changes?.get(id) || proposal]);
    }
    const active = new Set();
    for (const [id, proposal] of entries) {
      active.add(id); let card = cards.get(id);
      const bodyKey = JSON.stringify([proposal.edits, proposal.summary]);
      if (!card || card.bodyKey !== bodyKey) {
        const element = node('section', null, { class: 'plugin-preview plugin-review-card', 'data-proposal': id });
        const title = node('div', null, { class: 'plugin-review-heading' }), badge = node('small', status(proposal));
        title.append(node('strong', `${proposal.document || '当前文档'} · ${proposal.edits.length} 处修改`), badge); element.append(title, node('p', proposal.summary));
        const actions = node('div', null, { class: 'plugin-review-navigation' });
        if (host.changes) actions.append(button('正文查看', () => safe(() => host.changes.show(id))));
        element.append(actions);
        for (const [index, edit] of proposal.edits.entries()) {
          const diff = node('details', null, { class: 'plugin-diff' }); diff.open = false;
          diff.append(node('summary', `第 ${edit.line || 1} 行 · −${edit.before.length} / +${edit.insert.length}`), createChangeDiff(edit)); element.append(diff);
        }
        if (!proposal.status || proposal.status === 'pending') {
          let allow;
          if (proposal.risks?.length) {
            const warning = node('div', null, { class: 'plugin-resource-review' });
            for (const risk of proposal.risks) warning.append(node('code', risk.value));
            allow = node('input', null, { type: 'checkbox' }); const label = node('label'); label.append(allow, document.createTextNode('允许本次资源')); warning.append(label); element.append(warning);
          }
          const apply = button('确认应用全部修改', () => safe(() => host.approve(plugin, id, { allowResources: allow?.checked === true })));
          apply.disabled = !!allow; allow?.addEventListener('change', () => { apply.disabled = !allow.checked; });
          const controls = node('div', null, { class: 'plugin-review-actions' }); controls.append(apply, button('放弃建议', () => host.discard(plugin, id))); element.append(controls);
        }
        card?.element.remove(); card = { element, bodyKey }; cards.set(id, card);
      }
      card.element.querySelector('.plugin-review-heading small').textContent = status(proposal);
      const finished = proposal.status && proposal.status !== 'pending';
      if (finished) { card.element.querySelector('.plugin-review-actions')?.remove(); card.element.querySelector('.plugin-resource-review')?.remove(); }
      const navigation = card.element.querySelector('.plugin-review-navigation');
      let undo = navigation.querySelector('[data-revert]');
      if (host.changes && proposal.status === 'applied' && !undo) { undo = button('撤销本次', () => safe(() => host.changes.revert(id))); undo.dataset.revert = id; navigation.append(undo); }
      if (proposal.status !== 'applied') undo?.remove();
      const parent = anchors.get(id) || root;
      if (card.element.parentNode !== parent) parent.append(card.element);
    }
    for (const [id, card] of cards) if (!active.has(id)) { card.element.remove(); cards.delete(id); }
  };
}
