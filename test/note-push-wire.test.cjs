'use strict';

const test = require('node:test');
const assert = require('node:assert');
const {
  markdownToFmt2,
  buildAddDocRequest,
  pushNote,
  wikilinkTargets,
  findLinkFile,
  countWords,
  hasWikilinks
} = require('../note-push');

const ids = () => {
  let n = 0;
  return () => 'n' + (++n);
};

const docNode = (docId, title) => ({
  docId: docId,
  title: title,
  mediaType: 11,
  url: 'http://ima.qq.note/note.com',
  children: [{ text: '' }],
  type: 'inline_link'
});

/* 边界 1: 目标标题里含 Obsidian 不允许的 | [ ] —— 不可误解析, 原文保留 */
test('边界1 标题含 | [ ]: 不误解析, 原文保留为纯文本', () => {
  const nodes = markdownToFmt2('见 [[带|竖线的标题]] 与 [[方[括号]]] 两处', {
    nextId: ids(),
    /* 这类目标在 Obsidian 里无法写成合法双链, 真实解析也拿不到编号 */
    resolve: () => null
  });
  const text = JSON.stringify(nodes);
  assert.ok(!text.includes('"inline_link"'), '不得生成 inline_link');
  assert.ok(text.includes('[[带|竖线的标题]]'), '原文必须保留');
  assert.ok(text.includes('[[方[括号]]]'), '方括号原文必须保留');
});

/* 边界 2: 双链指向的笔记在 ima 侧不存在 */
test('边界2 目标在 ima 侧不存在: 降级为原文, 记入 unresolved', async () => {
  const nodes = markdownToFmt2('看 [[还没推过的笔记]]', { nextId: ids(), resolve: () => null });
  assert.ok(!JSON.stringify(nodes).includes('"inline_link"'));
  assert.strictEqual(nodes[0].children.length, 1);
  assert.strictEqual(nodes[0].children[0].text, '看 [[还没推过的笔记]]');

  const r = await pushNote({
    call: async () => ({ code: 0, docid: '9002', doc_ver: { doc_ver: 'v1' } }),
    markdown: '看 [[还没推过的笔记]]',
    title: '未解析',
    resolve: () => null
  });
  assert.deepStrictEqual(r.unresolved, ['还没推过的笔记']);
  assert.deepStrictEqual(r.citedDocIds, []);
});

/* 边界 3: 双链自引用(指向本篇) */
test('边界3 自引用: 目标编号未定时保留原文, 不上报引用', async () => {
  const nodes = markdownToFmt2('本篇见 [[本篇]]', { nextId: ids(), resolve: () => null });
  assert.ok(!JSON.stringify(nodes).includes('"inline_link"'));
  const r = await pushNote({
    call: async () => ({ code: 0, docid: '9003', doc_ver: { doc_ver: 'v1' } }),
    markdown: '本篇见 [[本篇]]',
    title: '本篇',
    resolve: () => null
  });
  assert.deepStrictEqual(r.unresolved, ['本篇']);
  assert.deepStrictEqual(r.citedDocIds, []);
});

/* 边界 4: 同一篇里同时有双链和普通外链 */
test('边界4 双链 + 普通外链共存: inline_link 与 a 各归各', () => {
  const nodes = markdownToFmt2('双链 [[目标B]] 外链 [ima](https://ima.qq.com)', {
    nextId: ids(),
    resolve: () => docNode('7536747403565698', '目标B')
  });
  const kids = nodes[0].children;
  const link = kids.find((x) => x.type === 'inline_link');
  const ext = kids.find((x) => x.type === 'a');
  assert.strictEqual(link.docId, '7536747403565698');
  assert.strictEqual(link.mediaType, 11);
  assert.strictEqual(ext.url, 'https://ima.qq.com');
  assert.deepStrictEqual(ext.children, [{ text: 'ima' }]);
});

test('双链识别: hasWikilinks / wikilinkTargets / countWords', () => {
  assert.strictEqual(hasWikilinks('普通正文'), false);
  assert.strictEqual(hasWikilinks('看 [[A|别名#小节]]'), true);
  assert.deepStrictEqual(wikilinkTargets('[[A|x]] [[B#h]] [[A]] [[C^blk]]'), ['A', 'B', 'C']);
  assert.strictEqual(countWords('中文两字 ab cd'), 6);
});

test('本地目标解析: 精确路径优先, 唯一 basename 兜底, 重名不猜', () => {
  const files = [
    { path: '日记/2026-12-11.md', basename: '2026-12-11' },
    { path: '项目/笔记A.md', basename: '笔记A' },
    { path: '归档/笔记A.md', basename: '笔记A' },
    { path: '目标笔记B.md', basename: '目标笔记B' }
  ];
  assert.strictEqual(findLinkFile('目标笔记B', files).path, '目标笔记B.md');
  assert.strictEqual(findLinkFile('目标笔记B.md', files).path, '目标笔记B.md');
  assert.strictEqual(findLinkFile('日记/2026-12-11', files).path, '日记/2026-12-11.md');
  assert.strictEqual(findLinkFile('不存在', files), null);
  assert.strictEqual(findLinkFile('笔记A', files), null, '重名 basename 不得猜一个');
});

test('add_doc 请求体: 知识库归属字段', () => {
  const body = buildAddDocRequest({
    docId: 'local-1',
    title: 't',
    content: [{ type: 'p', id: 'p', children: [{ text: 'x' }] }],
    createTime: 1,
    modifyTime: 2,
    kbId: 'kb-9',
    folderId: 'f-9',
    wordsNum: 1
  });
  assert.strictEqual(body.knowledge_base_id, 'kb-9');
  assert.strictEqual(body.knowledge_folder_id, 'f-9');
});

test('pushNote 新建: add_doc 一次成型, 两个引用都进 cited_docids', async () => {
  const actions = [];
  const r = await pushNote({
    call: async (action, body) => {
      actions.push({ action: action, body: body });
      return { code: 0, docid: '9001', doc_ver: { doc_ver: 'v1' } };
    },
    markdown: '引用 [[A]] 和 [[B]]',
    title: '接线测试',
    resolve: (t) => ({ A: { docId: 'a1', title: 'A' }, B: { docId: 'b1', title: 'B' } }[t] || null),
    kbId: 'kb-1'
  });
  /* add_doc 建笔记 + get_doc 读回记指纹 */
  assert.strictEqual(actions.length, 2);
  assert.strictEqual(actions[0].action, 'add_doc');
  assert.strictEqual(actions[1].action, 'get_doc');
  assert.strictEqual(actions[0].body.knowledge_base_id, 'kb-1');
  assert.ok(Array.isArray(actions[0].body.doc_info.attach_info.attach_info));
  assert.strictEqual(r.mode, 'add');
  assert.strictEqual(r.noteId, '9001');
  assert.deepStrictEqual(r.citedDocIds, ['a1', 'b1']);
  assert.deepStrictEqual(r.unresolved, []);
  assert.strictEqual(r.content.filter((n) => n.children.some((c) => c.type === 'inline_link')).length, 1);
});

test('pushNote 更新: 先 get_doc 取版本, 再 set_doc 整篇覆盖', async () => {
  const actions = [];
  const r = await pushNote({
    call: async (action, body) => {
      actions.push({ action: action, body: body });
      if (action === 'get_doc') {
        return {
          code: 0,
          doc_ver: { doc_ver: 'ver-7' },
          doc_info: {
            basic_info: { basic_info: { docid: '7001', create_time: 1700000000000, title: '旧标题', summary: '旧摘要' } },
            content_info: { content_info: { content: '[]' } }
          }
        };
      }
      return { code: 0, docid: '7001', doc_ver: { doc_ver: 'ver-8' }, doc_info: { basic_info: { basic_info: { docid: '7001' } } } };
    },
    markdown: '更新 [[A]]',
    title: '新标题',
    resolve: (t) => (t === 'A' ? { docId: 'a1', title: 'A' } : null),
    existing: { docId: '7001' }
  });
  /* get_doc 读最新版 -> set_doc 整篇覆盖 -> get_doc 读回记冲突防护指纹 */
  assert.deepStrictEqual(actions.map((x) => x.action), ['get_doc', 'set_doc', 'get_doc']);
  const set = actions[1].body;
  assert.strictEqual(set.docid, '7001');
  assert.strictEqual(set.doc_ver.doc_ver, 'ver-7');
  assert.strictEqual(set.doc_info.basic_info.basic_info.create_time, 1700000000000);
  assert.strictEqual(set.doc_info.basic_info.basic_info.title, '新标题');
  assert.strictEqual(set.doc_info.basic_info.basic_info.summary, '旧摘要');
  assert.deepStrictEqual(set.doc_info.bilink_info.cited_docids, ['a1']);
  assert.strictEqual(r.mode, 'set');
  assert.strictEqual(r.backendVersion, 'ver-8');
});

test('pushNote 失败: 服务端非 0 直接抛错, 不返回半成品', async () => {
  await assert.rejects(
    () => pushNote({
      call: async () => ({ code: 41, msg: '登录失败' }),
      markdown: '看 [[A]]',
      title: '失败',
      resolve: () => ({ docId: 'a1', title: 'A' })
    }),
    /add_doc code=41/
  );
});

test('pushNote 更新失败: set_doc 非 0 抛错, 不静默成功', async () => {
  await assert.rejects(
    () => pushNote({
      call: async (action) => (action === 'get_doc'
        ? { code: 0, doc_ver: { doc_ver: 'v1' }, doc_info: { basic_info: { basic_info: { docid: '7001', create_time: 1 } } } }
        : { code: 200001, msg: 'busy' }),
      markdown: '看 [[A]]',
      title: '失败更新',
      resolve: () => ({ docId: 'a1', title: 'A' }),
      existing: { docId: '7001' }
    }),
    /set_doc code=200001/
  );
});

test('pushNote 远端已删除(100006): 默认跳过, Force 才退回 add_doc 重建', async () => {
  const actions = [];
  const r = await pushNote({
    call: async (action) => {
      actions.push(action);
      if (action === 'get_doc') return { code: 100006, msg: 'GetDoc doc is delete' };
      return { code: 0, docid: '9100', doc_ver: { doc_ver: 'v2' } };
    },
    markdown: '看 [[A]]',
    title: '重建',
    resolve: () => ({ docId: 'a1', title: 'A' }),
    existing: { docId: '7001' }
  });
  /* 4M: 默认只读一次 get_doc 就 skipped, 不重建 */
  assert.deepStrictEqual(actions, ['get_doc']);
  assert.strictEqual(r.mode, 'skipped');
  assert.strictEqual(r.reason, 'deleted_remote');

  /* Force 才重建: get_doc(100006) -> add_doc -> get_doc 读回 */
  const actions2 = [];
  const r2 = await pushNote({
    call: async (action) => {
      actions2.push(action);
      if (action === 'get_doc') return { code: 100006, msg: 'GetDoc doc is delete' };
      return { code: 0, docid: '9100', doc_ver: { doc_ver: 'v2' } };
    },
    markdown: '看 [[A]]',
    title: '重建',
    resolve: () => ({ docId: 'a1', title: 'A' }),
    existing: { docId: '7001' },
    force: true
  });
  assert.deepStrictEqual(actions2, ['get_doc', 'add_doc', 'get_doc']);
  assert.strictEqual(r2.mode, 'add');
  assert.strictEqual(r2.noteId, '9100');
});
