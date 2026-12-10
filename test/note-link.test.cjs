'use strict';

const test = require('node:test');
const assert = require('node:assert');
const nl = require('../note-link.js');

const DOC = (children) => JSON.stringify([{ id: 'p1', type: 'p', children: children }]);
const link = (docId, title) => ({ type: 'inline_link', docId: docId, title: title, mediaType: 11 });

test('01 基本引用还原成 wikilink', () => {
  const md = nl.renderFmt2Doc(DOC([{ text: '前文 ' }, link('7536747403565698', '目标笔记B'), { text: ' 后文' }]), {
    resolve: (id) => (id === '7536747403565698' ? { title: '目标笔记B', path: '目标笔记B.md' } : null)
  });
  assert.strictEqual(md.markdown, '前文 [[目标笔记B]] 后文\n');
});

test('02 改名后以 docId 为准，title 只作显示', () => {
  const md = nl.renderFmt2Doc(DOC([link('1001', '旧名')]), {
    resolve: () => ({ title: '新名', path: '新名.md' })
  });
  assert.strictEqual(md.markdown, '[[新名|旧名]]\n');
});

test('03 目标不在 vault：默认悬空 wikilink 并计入 unresolved', () => {
  const md = nl.renderFmt2Doc(DOC([link('2002', '未归档笔记')]), { resolve: () => null });
  assert.strictEqual(md.markdown, '[[未归档笔记]]\n');
  assert.strictEqual(md.unresolved.length, 1);
});

test('04 目标不在 vault：missing=text 降级纯文本', () => {
  const md = nl.renderFmt2Doc(DOC([link('2003', '未归档笔记')]), { resolve: () => null, missing: 'text' });
  assert.strictEqual(md.markdown, '未归档笔记\n');
});

test('05 同一目标多次引用，逐处还原不去重', () => {
  const md = nl.renderFmt2Doc(DOC([link('3003', 'A'), { text: '、' }, link('3003', 'A')]), {
    resolve: () => ({ title: 'A', path: 'A.md' })
  });
  assert.strictEqual(md.markdown, '[[A]]、[[A]]\n');
  assert.strictEqual(md.links.length, 2);
});

test('06 title 含 |：wikilink 无法表达，降级 markdown 链接', () => {
  const md = nl.renderFmt2Doc(DOC([link('4004', 'A|B')]), {
    resolve: () => ({ title: 'A|B', path: 'A|B.md' })
  });
  assert.strictEqual(md.markdown, '[A|B](A%7CB.md)\n');
});

test('07 title 含 [ ] # ^：降级 markdown 链接并保留原文', () => {
  const md = nl.renderFmt2Doc(DOC([link('5005', 'Draft [v2] #1 ^x')]), {
    resolve: () => ({ title: 'Draft [v2] #1 ^x', path: 'Draft [v2] #1 ^x.md' })
  });
  assert.strictEqual(md.markdown, '[Draft \\[v2\\] #1 ^x](Draft%20%5Bv2%5D%20%231%20%5Ex.md)\n');
});

test('08 显示别名里的 | 需转义成 \\|', () => {
  const md = nl.renderFmt2Doc(DOC([link('6006', '甲|乙')]), {
    resolve: () => ({ title: '新标题', path: '新标题.md' })
  });
  assert.strictEqual(md.markdown, '[[新标题|甲\\|乙]]\n');
});

test('09 普通 a 节点仍是 markdown 链接，不冒充双链', () => {
  const md = nl.renderFmt2Doc(DOC([{ type: 'a', url: 'https://example.com', children: [{ text: '外链' }] }]));
  assert.strictEqual(md.markdown, '[外链](https://example.com)\n');
});

test('10 标题与段落混排，引用夹在文本中间', () => {
  const doc = JSON.stringify([
    { id: 'h', type: 'h2', children: [{ text: '小节' }] },
    { id: 'p', type: 'p', children: [{ text: '见 ' }, link('7007', 'B'), { text: '。' }] }
  ]);
  const md = nl.renderFmt2Doc(doc, { resolve: () => ({ title: 'B', path: 'B.md' }) });
  assert.strictEqual(md.markdown, '## 小节\n\n见 [[B]]。\n');
});

test('11 isWikilinkSafe 边界字符判定', () => {
  assert.strictEqual(nl.isWikilinkSafe('普通笔记'), true);
  assert.strictEqual(nl.isWikilinkSafe('A|B'), false);
  assert.strictEqual(nl.isWikilinkSafe('A#B'), false);
  assert.strictEqual(nl.isWikilinkSafe('A[B]'), false);
  assert.strictEqual(nl.isWikilinkSafe('A^B'), false);
});

test('12 推送侧节点构造与客户端 ble() 同形', () => {
  const node = nl.toInlineLinkNode({ docId: '7536747403565698', title: '目标笔记B' });
  assert.deepStrictEqual(node, {
    type: 'inline_link',
    url: 'http://ima.qq.note/note.com',
    title: '目标笔记B',
    target: '_blank',
    displayStyle: 'icon-text',
    children: [{ text: '' }],
    mediaType: 11,
    docId: '7536747403565698'
  });
});

test('13 extractInlineLinks 只挑引用节点', () => {
  const doc = JSON.stringify([{ type: 'p', children: [{ text: 'x' }, link('8008', 'B')] }]);
  assert.deepStrictEqual(nl.extractInlineLinks(doc), [{ docId: '8008', title: 'B', mediaType: 11 }]);
});

test('14 坏输入直接抛错，不静默产出半截文档', () => {
  assert.throws(() => nl.renderFmt2Doc('not json'), /不是合法 JSON/);
  assert.throws(() => nl.renderFmt2Doc('{"a":1}'), /根节点必须是数组/);
});
