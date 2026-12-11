'use strict';

const test = require('node:test');
const assert = require('node:assert');

const nl = require('../note-link.js');
const notePull = require('../note-pull.js');
const notePush = require('../note-push.js');
const { NoteIndex } = require('../note-index.js');

function link(docId, title) {
  return { type: 'inline_link', docId: docId, title: title, mediaType: 11, url: 'http://ima.qq.note/note.com' };
}

function doc(nodes) {
  return JSON.stringify([{ id: 'p1', type: 'p', children: nodes }]);
}

/* 内存版拉取环境: exists/read/write 都落在 Map 上, 目标文件事先不存在的路径由调用方声明 */
function makeDeps(fmt2, opts) {
  const o = opts || {};
  const files = new Map(o.files || []);
  const deps = {
    files: files,
    getFmt2: async () => fmt2,
    index: o.index || { get: () => null },
    exists: (p) => files.has(p),
    readText: async (p) => files.get(p),
    writeText: async (p, text) => { files.set(p, text); },
    stripFrontmatter: (t) => String(t).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, ''),
    hash: (t) => String(t),
    missing: o.missing
  };
  return deps;
}

const entry = { mediaId: 'note_abc_9001', title: '远端标题' };

test('4C-1 推送记录反解: frontmatter 索引查不到时, docId -> 推送时的本地路径', async () => {
  const records = { get: (id) => (id === '9001' ? { hash: 'h', path: '项目/本地笔记.md' } : null) };
  const files = new Map([['项目/本地笔记.md', '']]);
  const deps = makeDeps(doc([link('9001', '远端标题')]), {
    files: files,
    index: notePull.composeIndex(new NoteIndex(), records, (p) => files.has(p))
  });
  const r = await notePull.pullNoteFile(deps, entry, '拉取/远端标题.md');
  /* 本地文件名与远端标题不同: 链到本地, 远端标题作显示别名 */
  assert.match(r.markdown, /\[\[本地笔记\|远端标题\]\]/);
  assert.deepStrictEqual(r.unresolved, []);
});

test('4C-2 记录路径已不在 vault: 不造假链接, 写悬空链并计入 unresolved', async () => {
  const records = { get: () => ({ hash: 'h', path: '已删除/旧名.md' }) };
  const deps = makeDeps(doc([link('9001', '远端标题')]), {
    index: notePull.composeIndex(new NoteIndex(), records, () => false)
  });
  const r = await notePull.pullNoteFile(deps, entry, '拉取/远端标题.md');
  assert.match(r.markdown, /\[\[远端标题\]\]/);
  assert.strictEqual(r.unresolved.length, 1);
  assert.strictEqual(r.unresolved[0].docId, '9001');
  assert.strictEqual(r.unresolved[0].title, '远端标题');
});

test('4C-3 目标改名后 title 不一致: 以 docId 的本地映射为准, 远端标题只作显示', async () => {
  const idx = new NoteIndex();
  idx.set('9001', { title: '新名字', path: '归档/新名字.md' });
  const deps = makeDeps(doc([link('9001', '旧标题')]), {
    files: new Map([['归档/新名字.md', '']]),
    index: idx
  });
  const r = await notePull.pullNoteFile(deps, entry, '拉取/旧标题.md');
  assert.match(r.markdown, /\[\[新名字\|旧标题\]\]/);
});

test('4C-4 同一目标多次引用: 逐处还原, 不去重', async () => {
  const deps = makeDeps(doc([
    { text: '先看 ' }, link('9001', 'B'),
    { text: ', 再看 ' }, link('9001', 'B')
  ]), { index: { get: () => ({ title: 'B', path: 'B.md' }) } });
  const r = await notePull.pullNoteFile(deps, entry, '拉取/x.md');
  assert.strictEqual((r.markdown.match(/\[\[B\]\]/g) || []).length, 2);
});

test('4C-5 别名转义: | [ ] # ^ 全部加反斜杠, 不破链', () => {
  const md = nl.renderFmt2Doc(doc([link('9001', '甲|乙[丙]#丁^戊')]), {
    resolve: () => ({ title: '本地', path: '本地.md' })
  });
  assert.match(md.markdown, /\[\[本地\|甲\\\|乙\\\[丙\\\]\\#丁\\\^戊\]\]/);
});

test('4C-6 本地文件名含 # ^ [ ]: 降级 markdown 链接, 不产坏 wikilink', () => {
  const md = nl.renderFmt2Doc(doc([link('9001', 'Draft #1')]), {
    resolve: () => ({ title: 'Draft #1 [v2]', path: 'Draft #1 [v2].md' })
  });
  assert.match(md.markdown, /^\[Draft #1\]\(Draft%20%231%20%5Bv2%5D\.md\)$/m);
});

test('4C-7 fmt1 退化内容: a 节点与裸链接按原样拉取, 不报错不猜', async () => {
  const fmt2 = JSON.stringify([{ id: 'p1', type: 'p', children: [
    { type: 'a', url: 'http://ima.qq.note/note.com', children: [{ text: '标题' }] },
    { text: ' 与 [标题](http://ima.qq.note/note.com)' }
  ] }]);
  const deps = makeDeps(fmt2, {});
  const r = await notePull.pullNoteFile(deps, entry, '拉取/退化.md');
  assert.match(r.markdown, /\[标题\]\(http:\/\/ima\.qq\.note\/note\.com\)/);
  assert.deepStrictEqual(r.unresolved, []);
});

test('4C-8 索引优先级: frontmatter 索引命中时不用旧推送记录', () => {
  const idx = new NoteIndex();
  idx.set('9001', { title: '新名', path: '新名.md' });
  const index = notePull.composeIndex(idx, { get: () => ({ path: '旧名.md' }) }, () => true);
  assert.deepStrictEqual(index.get('9001'), { title: '新名', path: '新名.md' });
});

test('4C-9 记录缺 path 或不存在时 composeIndex 返回 null', () => {
  const index = notePull.composeIndex(new NoteIndex(), { get: () => ({ hash: 'h' }) }, () => true);
  assert.strictEqual(index.get('9001'), null);
  assert.strictEqual(index.get(''), null);
});

test('4C-10 推送时把本地路径写进记录, 拉取侧才有得反解', async () => {
  const store = new Map();
  const guard = {
    get: (id) => store.get(String(id)) || null,
    put: (id, rec) => { store.set(String(id), rec); }
  };
  const r = await notePush.pushNote({
    call: async (action) => (action === 'get_doc'
      ? { code: 0, docid: '9500', doc_ver: { doc_ver: 'v1' },
          doc_info: { basic_info: { basic_info: { docid: '9500', modify_time: 1 } }, content_info: { content_info: { content: '[]' } } } }
      : { code: 0, docid: '9500', doc_ver: { doc_ver: 'v1' } }),
    markdown: '正文',
    title: '甲',
    path: '目录/甲.md',
    guard: guard
  });
  assert.strictEqual(store.get(r.noteId).path, '目录/甲.md');
});
