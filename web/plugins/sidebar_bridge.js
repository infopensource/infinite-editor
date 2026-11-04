// The workspace owns sidebar selection; plugins can only request a view.
// No editor contents, plugin RPC capabilities or credentials cross this bridge.
let current = document.querySelector('.file-sidebar')?.dataset.panel || 'files';
window.InfiniteSidebar = Object.freeze({
  current: () => current,
  open: view => { if (['extensions', 'plugin', 'files', 'outline'].includes(view)) dioxus.send(view); },
  close: () => dioxus.send('closed'),
  sync(view) {
    current = view;
    document.dispatchEvent(new CustomEvent('infinite:sidebar-changed', { detail: view }));
  },
});
document.dispatchEvent(new Event('infinite:sidebar-ready'));
await new Promise(() => {});
