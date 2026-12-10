'use strict';

const test = require('node:test');
const assert = require('node:assert');
const nl = require('../note-link.js');

const link = (docId, title) => ({ type: 'inline_link', docId: docId, title: title, mediaType: 11 });
const item = (indent, style, text, extra) => Object.assign({ type: 'p', indent: indent, listStyleType: style, children: [{ text: text }] }, extra || {});
const render = (doc, opts) => nl.renderFmt2Doc(JSON.stringify(doc), opts || {});

test('18 无序列表：逐项成行，不并段', () => {
  const r = render([
    item(1, 'disc', '苹果'),
    item(1, 'disc', '香蕉')
  ]);
  assert.strictEqual(r.markdown, '- 苹果\n- 香蕉\n');
  assert.deepStrictEqual(r.degraded, []);
});

test('19 有序列表：listStart 续号，同组递增', () => {
  const r = render([
    item(1, 'decimal', '第三项', { listGroup: 'g1', listStart: 3 }),
    item(1, 'decimal', '第四项', { listGroup: 'g1' })
  ]);
  assert.strictEqual(r.markdown, '3. 第三项\n4. 第四项\n');
});

test('20 嵌套两层：二级缩进两个空格', () => {
  const r = render([
    item(1, 'decimal', '安装', { listGroup: 'g1', listStart: 1 }),
    item(2, 'decimal', '下载', { listGroup: 'g2', listStart: 1 }),
    item(2, 'decimal', '解压', { listGroup: 'g2' })
  ]);
  assert.strictEqual(r.markdown, '1. 安装\n  1. 下载\n  2. 解压\n');
});

test('21 粗体：text.bold -> **…**', () => {
  const r = render([{ type: 'p', children: [{ text: '这里是' }, { text: '重点', bold: true }, { text: '内容' }] }]);
  assert.strictEqual(r.markdown, '这里是**重点**内容\n');
});

test('22 斜体：text.italic -> *…*', () => {
  const r = render([{ type: 'p', children: [{ text: '这里是' }, { text: '强调', italic: true }] }]);
  assert.strictEqual(r.markdown, '这里是*强调*\n');
});

test('23 行内代码：text.code -> 反引号，内容含反引号时加长定界符', () => {
  const r = render([{ type: 'p', children: [{ text: '执行 ' }, { text: 'npm test', code: true }, { text: ' 与 ' }, { text: 'a`b', code: true }] }]);
  assert.strictEqual(r.markdown, '执行 `npm test` 与 ``a`b``\n');
});

test('24 格式叠加：粗体+斜体+代码按 code -> italic -> bold 包裹', () => {
  const r = render([{ type: 'p', children: [{ text: 'x', bold: true, italic: true, code: true }] }]);
  assert.strictEqual(r.markdown, '***`x`***\n');
});

test('25 混合嵌套：列表项里带粗体与双链', () => {
  const r = render([
    { type: 'p', indent: 1, listStyleType: 'disc', children: [
      { text: '见 ', bold: true }, link('111', '目标笔记')
    ] }
  ], { resolve: (id) => (id === '111' ? { title: '目标笔记', path: '目标笔记.md' } : null) });
  assert.strictEqual(r.markdown, '- **见** [[目标笔记]]\n');
  assert.strictEqual(r.links.length, 1);
});

test('26 空列表项：只留标记，不留尾空格', () => {
  const r = render([
    { type: 'p', indent: 1, listStyleType: 'disc', children: [] },
    item(1, 'decimal', '有内容', { listGroup: 'g', listStart: 1 })
  ]);
  assert.strictEqual(r.markdown, '-\n1. 有内容\n');
});

test('27 未知节点：块级与行内都降级纯文本并记入 degraded', () => {
  const r = render([
    { type: 'callout', children: [{ text: '别慌，这只是未知块' }] },
    { type: 'p', children: [{ text: '联系 ' }, { type: 'mention', children: [{ text: '@张三' }] }] }
  ]);
  assert.strictEqual(r.markdown, '别慌，这只是未知块\n\n联系 @张三\n');
  assert.deepStrictEqual(r.degraded, [
    { type: 'callout', text: '别慌，这只是未知块' },
    { type: 'mention', text: '@张三' }
  ]);
});

test('28 双链输出回归：与 2C 后逐字节一致', () => {
  const doc = [
    { type: 'h2', children: [{ text: '小节' }] },
    { type: 'p', children: [{ text: '前文 ' }, link('111', '目标B'), { text: ' 后文' }] },
    { type: 'p', children: [link('222', '旧名')] },
    { type: 'p', children: [link('333', '不存在')] }
  ];
  const r = render(doc, {
    resolve: (id) => {
      if (id === '111') return { title: '目标B', path: '目标B.md' };
      if (id === '222') return { title: '新名', path: '新名.md' };
      return null;
    }
  });
  assert.strictEqual(r.markdown, '## 小节\n\n前文 [[目标B]] 后文\n\n[[新名|旧名]]\n\n[[不存在]]\n');
  assert.deepStrictEqual(r.unresolved.map(x => x.docId), ['333']);
});

test('29 代码块：code_line 逐行还原，不被压成一行', () => {
  const r = render([
    { type: 'code_block', children: [
      { type: 'code_line', children: [{ text: '第一行' }] },
      { type: 'code_line', children: [{ text: '第二行' }] }
    ] }
  ]);
  assert.strictEqual(r.markdown, '```\n第一行\n第二行\n```\n');
});
