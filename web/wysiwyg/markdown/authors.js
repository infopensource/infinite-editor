const maxBytes = 32 * 1024;
export const authorEntryLimit = 128;
const idPattern = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/u;
const emailPattern = /^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z0-9-]+$/u;
const control = /[\u0000-\u001f\u007f-\u009f]/u;
const entities = { amp: "&", quot: '"', apos: "'", "#39": "'", lt: "<", gt: ">" };

function escapeAttribute(value) {
  return value.replace(/[&"<>]/gu, c => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" })[c]);
}

function readAttributes(input) {
  const attributes = Object.create(null);
  while (input.trim()) {
    const match = /^[ \t]+([A-Za-z]+)[ \t]*=[ \t]*(?:"([^"<>]*)"|'([^'<>]*)')/u.exec(input);
    if (!match || Object.hasOwn(attributes, match[1])) return null;
    const raw = match[2] ?? match[3];
    if (control.test(raw)) return null;
    attributes[match[1]] = raw.replace(/&(amp|quot|apos|#39|lt|gt);/gu, (_, entity) => entities[entity]).trim();
    input = input.slice(match[0].length);
  }
  return attributes;
}

export function validateAuthors(data) {
  if (!data || !Array.isArray(data.people) || !Array.isArray(data.affiliations)) {
    return "作者信息格式不正确";
  }
  if (data.people.length > authorEntryLimit || data.affiliations.length > authorEntryLimit) {
    return "作者和单位分别最多可添加 128 条";
  }
  const ids = new Set();
  for (const entry of data.affiliations) {
    if (!entry || typeof entry.id !== "string" || !idPattern.test(entry.id)) {
      return "单位 ID 须以英文字母开头，最多 32 个字符，可包含数字、连字符和下划线";
    }
    if (ids.has(entry.id)) return "单位 ID 重复：" + entry.id;
    if (typeof entry.name !== "string" || !entry.name.trim() || control.test(entry.name)) return "请填写单位名称";
    ids.add(entry.id);
  }
  for (const person of data.people) {
    if (!person || typeof person.name !== "string" || !person.name.trim() || control.test(person.name)) {
      return "请填写作者姓名";
    }
    if (person.email != null && (typeof person.email !== "string" || !emailPattern.test(person.email))) {
      return "请输入有效的通信邮箱";
    }
    if (!Array.isArray(person.affiliations)) return "单位 ID 格式不正确";
    const seen = new Set();
    for (const id of person.affiliations) {
      if (!ids.has(id)) return "未定义的单位 ID：" + id;
      if (seen.has(id)) return "同一位作者重复引用单位 ID：" + id;
      seen.add(id);
    }
  }
  const body = authorsBody(data);
  if (body.length > maxBytes || new TextEncoder().encode(body).length > maxBytes) return "作者信息不能超过 32 KiB";
  return "";
}

export function parseAuthors(body) {
  if (body.length > maxBytes || new TextEncoder().encode(body).length > maxBytes) return null;
  const data = { people: [], affiliations: [] };
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^<(author|affiliation)([^\n]*)\/>$/u.exec(line);
    if (!match) return null;
    const attrs = readAttributes(match[2]);
    if (!attrs) return null;
    const { name, email, affiliations, id } = attrs;
    if (match[1] === "author") {
      if (Object.keys(attrs).some(key => !["name", "email", "affiliations"].includes(key))) return null;
      data.people.push({ name, affiliations: affiliations == null ? [] : affiliations.split(",").map(id => id.trim()), email: email ?? null });
    } else {
      if (Object.keys(attrs).some(key => !["id", "name"].includes(key))) return null;
      data.affiliations.push({ id, name });
    }
  }
  return validateAuthors(data) ? null : data;
}

export function authorsBody(data) {
  const attr = (name, value) => " " + name + '="' + escapeAttribute(value) + '"';
  const people = data.people.map(person => "<author" + attr("name", person.name)
    + (person.affiliations.length ? attr("affiliations", person.affiliations.join(", ")) : "")
    + (person.email ? attr("email", person.email) : "") + " />");
  const units = data.affiliations.map(unit => "<affiliation" + attr("id", unit.id) + attr("name", unit.name) + " />");
  return [people.join("\n"), units.join("\n")].filter(Boolean).join("\n\n");
}

export function authorsMarkdown(data) {
  return "<authors>\n" + authorsBody(data) + "\n</authors>";
}

export function authorsDOM(data) {
  const byline = ["p"];
  const numbers = new Map();
  data.people.forEach((person, index) => {
    if (index) byline.push(", ");
    byline.push(person.name);
    const labels = person.affiliations.map(id => {
      if (!numbers.has(id)) numbers.set(id, numbers.size + 1);
      return numbers.get(id);
    });
    if (person.email) labels.push("*");
    if (labels.length) byline.push(["sup", labels.join(",")]);
  });
  const names = new Map(data.affiliations.map(unit => [unit.id, unit.name]));
  const details = [...numbers].map(([id, number]) => ["p", ["sup", String(number)], " " + names.get(id)]);
  for (const person of data.people) {
    if (person.email) details.push(["p", ["sup", "*"], " " + person.name + " ", ["a", { href: "mailto:" + person.email }, person.email]]);
  }
  return ["section", {
    class: "paper-author paper-authors",
    "data-paper-authors": "true",
    "data-author-body": authorsBody(data),
  }, ...(data.people.length ? [byline] : []), ...details];
}
