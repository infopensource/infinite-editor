// Publish selection semantics only. Dioxus owns the controls and their lifetime.
export function publishFormat(doc, marks, style, mixed = []) {
  const bridge = doc.getElementById("selection-format-bridge");
  if (!bridge) return;
  const value = JSON.stringify({ marks: [...marks], mixed, style });
  if (bridge.value === value) return;
  bridge.value = value;
  bridge.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
}
