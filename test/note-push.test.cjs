'use strict';

const test = require('node:test');
const assert = require('node:assert');
const {
  markdownToFmt2,
  parseInline,
  computeCitedDocIds,
  buildSetDocRequest,
  buildAddDocRequest
} = require('../note-push');

const ids = () => {
  let n = 0;
  return () => 'n' + (++n);
};

const resolveMap = (map) => (target) => map[target] || null;

test('标题与段落：heading 级别和 p 节点', () => {
  const nodes = markdownToFmt2('# 标题\n\n正文一行\n第二行', { nextId: ids() });
  assert.strictEqual(nodes.length, 2);
  assert.strictEqual(nodes[0].type, 'h1');
  assert.strictEqual(nodes[0].children[0].text, '标题');
  assert.strictEqual(nodes[1].type, 'p');
  assert.strictEqual(nodes[1].children[0].text, '正文一行\n第二行');
});

test('已解析的双链：inline_link + mediaType 11 + docId', () => {
  const nodes = markdownToFmt2('引用：[[目标笔记B]] 完', {
    nextId: ids(),
    resolve: resolveMap({ 目标笔记B: { docId: '7536747403565698', title: '目标笔记B' } })
  });
  const kids = nodes[0].children;
  const link = kids.find((x) => x.type === 'inline_link');
  assert.ok(link, '应生成 inline_link');
  assert.strictEqual(link.docId, '7536747403565698');
  assert.strictEqual(link.mediaType, 11);
  assert.strictEqual(link.title, '目标笔记B');
  assert.strictEqual(link.url, 'http://ima.qq.note/note.com');
  assert.deepStrictEqual(link.children, [{ text: '' }]);
});

test('未解析的双链：原样保留为文本，不丢内容', () => {
  const nodes = markdownToFmt2('看 [[没有这篇]]', { nextId: ids(), resolve: () => null });
  assert.strictEqual(nodes[0].children.length, 1);
  assert.strictEqual(nodes[0].children[0].text, '看 [[没有这篇]]');
  assert.ok(!nodes[0].children.some((x) => x.type === 'inline_link'));
});

test('别名写法：显示名取解析结果的 title，docId 为准', () => {
  const nodes = markdownToFmt2('[[目标B|改名后的B]]', {
    nextId: ids(),
    resolve: resolveMap({ 目标B: { docId: '111', title: '目标B' } })
  });
  const link = nodes[0].children.find((x) => x.type === 'inline_link');
  assert.strictEqual(link.docId, '111');
  assert.strictEqual(link.title, '目标B');
});

test('列表：两级缩进与有序续号', () => {
  const md = '- 第一项\n  - 子项\n1. 有序一\n2. 有序二';
  const nodes = markdownToFmt2(md, { nextId: ids() });
  assert.strictEqual(nodes[0].listStyleType, 'bulleted');
  assert.strictEqual(nodes[0].indent, 1);
  assert.strictEqual(nodes[1].indent, 2);
  assert.strictEqual(nodes[2].listStyleType, 'decimal');
  assert.strictEqual(nodes[2].listStart, 1);
  assert.strictEqual(nodes[3].listStart, 2);
});

test('代码块：code_block + code_line', () => {
  const nodes = markdownToFmt2('```js\nconst a = 1;\nconsole.log(a);\n```', { nextId: ids() });
  assert.strictEqual(nodes[0].type, 'code_block');
  assert.strictEqual(nodes[0].language, 'js');
  assert.deepStrictEqual(nodes[0].children.map((c) => c.children[0].text), ['const a = 1;', 'console.log(a);']);
  assert.strictEqual(nodes[0].children[0].type, 'code_line');
});

test('行内格式：粗体 / 斜体 / 行内代码 / 普通链接', () => {
  const nodes = markdownToFmt2('**粗** *斜* `码` [文](https://x.y)', { nextId: ids() });
  const kids = nodes[0].children;
  assert.deepStrictEqual(
    kids.map((k) => (k.type === 'a' ? 'a:' + k.url : [k.text, !!k.bold, !!k.italic, !!k.code].join('|'))),
    ['粗|true|false|false', ' |false|false|false', '斜|false|true|false', ' |false|false|false', '码|false|false|true', ' |false|false|false', 'a:https://x.y']
  );
});

test('cited_docids：去重、保序、忽略非笔记链接', () => {
  const nodes = parseInline('[[A]] [[B]] [[A]] [外链](https://q.q)', {
    resolve: (t) => (t === 'A' ? { docId: 'a1', title: 'A' } : t === 'B' ? { docId: 'b1', title: 'B' } : null)
  });
  assert.deepStrictEqual(computeCitedDocIds(nodes), ['a1', 'b1']);
  assert.deepStrictEqual(
    computeCitedDocIds([
      { type: 'a', mediaType: 11, docId: 'x' },
      { type: 'a', mediaType: 1, docId: 'y' },
      { type: 'inline_link', mediaType: 11, docId: 'x' }
    ]),
    ['x']
  );
});

test('set_doc 请求体：字段与客户端实现逐项对齐', () => {
  const content = [{ type: 'p', id: 'p1', children: [{ text: 'a' }, { type: 'inline_link', mediaType: 11, docId: 'd1', title: 'D', url: 'u', children: [{ text: '' }] }] }];
  const body = buildSetDocRequest({
    docId: '7536786351870779',
    title: '靶子',
    content,
    backendVersion: '1796909893428',
    createTime: 1796909893428,
    modifyTime: 1796952359227,
    summary: '摘要',
    wordsNum: 12
  });
  assert.strictEqual(body.docid, '7536786351870779');
  assert.strictEqual(body.req_id, '1796952359227');
  assert.strictEqual(body.doc_ver.doc_ver, '1796909893428');
  assert.strictEqual(body.doc_info.basic_info.version, '1796909893428');
  assert.deepStrictEqual(body.doc_info.bilink_info.cited_docids, ['d1']);
  assert.ok(Array.isArray(body.doc_info.attach_info.attach_info), 'attach_info 必须是数组');
  assert.strictEqual(body.doc_info.content_info.content_info.content, JSON.stringify(content));
  assert.strictEqual(body.op.op_content, true);
  assert.strictEqual(body.op.op_attach_detail, true);
  assert.strictEqual(body.operate_history, 0);
  assert.strictEqual(body.words_num, 12);
  assert.strictEqual(
    body.doc_info.basic_info.basic_info.content_size,
    Buffer.byteLength(JSON.stringify(content))
  );
});

test('add_doc 请求体：folder 字段与 words_num', () => {
  const body = buildAddDocRequest({
    docId: 'local-abc',
    title: '新笔记',
    content: [{ type: 'p', id: 'p', children: [{ text: 'x' }] }],
    createTime: 1,
    modifyTime: 2,
    folderId: 'f1',
    folderName: '文件夹',
    wordsNum: 3
  });
  assert.strictEqual(body.doc_info.basic_info.basic_info.docid, 'local-abc');
  assert.strictEqual(body.doc_info.basic_info.basic_info.folder_id, 'f1');
  assert.strictEqual(body.doc_info.basic_info.basic_info.folder_name, '文件夹');
  assert.strictEqual(body.words_num, 3);
  assert.strictEqual(body.is_guide_doc, false);
});

test('空文档不炸：至少返回空数组', () => {
  assert.deepStrictEqual(markdownToFmt2('', { nextId: ids() }), []);
});
