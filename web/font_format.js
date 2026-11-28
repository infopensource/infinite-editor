// Keep the persisted HTML deliberately small: only font names and point sizes.
export function normalizeFontFamily(value) {
  const family = String(value ?? "").trim();
  return family.length <= 100 && /^[\p{L}\p{N} _.-]+$/u.test(family) ? family : null;
}

export function normalizeFontSize(value) {
  const text = String(value ?? "");
  const size = Number(text);
  return /^\d+(?:\.\d+)?$/.test(text) && size >= 1 && size <= 512 ? String(size) : null;
}

export function fontCommand(name) {
  const match = /^(font_family|font_size):(.*)$/u.exec(name);
  if (!match) return null;
  const value = match[1] === "font_family" ? normalizeFontFamily(match[2]) : normalizeFontSize(match[2]);
  return value ? { type: match[1], value } : null;
}

export function fontSpan(type, value) {
  return `<span style="${type === "font_family" ? `font-family:${value}` : `font-size:${value}pt`}">`;
}

export function parseFontSpan(source) {
  const family = /^<span style="font-family:([^"]+)">$/u.exec(source);
  if (family && normalizeFontFamily(family[1])) return { type: "font_family", value: family[1] };
  const size = /^<span style="font-size:([\d.]+)pt">$/u.exec(source);
  return size && normalizeFontSize(size[1]) ? { type: "font_size", value: normalizeFontSize(size[1]) } : null;
}
