// Model-facing vocabulary and cover composition belong to the extension.
const choice = (...values) => ({ type: 'string', enum: values });
const number = (minimum, maximum) => ({ type: 'number', minimum, maximum });
const font = choice('cjk-serif', 'cjk-sans', 'times', 'georgia', 'sans');
const alignment = choice('start', 'center');
export const themeFields = {
  expected: { type: 'string', description: '读取布局入口得到的 version' },
  name: { type: 'string', minLength: 1, maxLength: 64 },
  paper: choice('a4', 'a5', 'letter'), language: choice('chinese', 'english'),
  font, heading_font: font, body_size_pt: number(8, 18), line_height: number(1.15, 2.5),
  paragraph_spacing_pt: number(0, 20), body_indent_em: number(0, 3),
  margins_mm: { type: 'array', minItems: 4, maxItems: 4, items: number(0, 50), description: '毫米，依次为上、右、下、左' },
  title_size_pt: number(14, 32), section_size_pt: number(10, 20),
  title_alignment: alignment, section_alignment: alignment, abstract_alignment: alignment,
  abstract_style: choice('plain', 'ruled', 'tinted'), abstract_label: { type: 'string', minLength: 1, maxLength: 64 },
  section_rule: { type: 'boolean' }, hyphenation: { type: 'boolean' },
  accent: { type: 'string', description: '#RRGGBB' },
};

const line = {
  text: { type: 'string', minLength: 1, maxLength: 200 },
  size_pt: number(8, 48), align: choice('center', 'left', 'right'), bold: { type: 'boolean' },
};
export const coverFields = {
  lines: { type: 'array', minItems: 1, maxItems: 24, items: {
    type: 'object', properties: line, required: Object.keys(line), additionalProperties: false,
  } },
};

export function coverProposal({ lines }) {
  if (!Array.isArray(lines) || !lines.length || lines.length > 24) throw new Error('封面须有 1–24 行');
  const paragraphs = lines.map(item => {
    const { text, size_pt, align, bold } = item ?? {};
    if (typeof text !== 'string' || !text.trim() || text.length > 200 || /[\x00-\x1f\x7f]/.test(text)
      || !Number.isFinite(size_pt) || size_pt < 8 || size_pt > 48 || !line.align.enum.includes(align)
      || typeof bold !== 'boolean' || Object.keys(item).some(key => !Object.hasOwn(line, key))) throw new Error('封面行格式无效');
    const plain = text.trim().replace(/[\\`*_{}\[\]<>~$&]/g, '\\$&');
    const styled = `<span style="font-size:${size_pt}pt">${plain}</span>`;
    return `${bold ? '**' + styled + '**' : styled}<!-- infinite-editor:align=${align} -->`;
  });
  const after = [...paragraphs, '<!-- infinite-editor:page-break -->', ''].join('\n\n');
  return { summary: '在正文前插入封面并分页', edits: [{ before: '', at: 0, after }] };
}
