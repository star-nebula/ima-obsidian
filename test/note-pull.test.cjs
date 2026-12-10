'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const ni = require('../note-index.js');
const np = require('../note-pull.js');

const stripFrontmatter = (t) => String(t).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

const link = (docId, title) => ({ type: 'inline_link', docId: docId, title: title, mediaType: 11 });
const doc = (children) => JSON.stringify([{ id: 'p1', type: 'p', children: children }]);

function mkTemp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ima-pull-'));
  return dir;
}

function depsFor(root, fmt2, index) {
  const abs = (p) => path.join(root, p);
  const idx = index || new ni.NoteIndex();
  return {
    getFmt2: async () => fmt2,
    index: idx,
    exists: (p) => fs.existsSync(abs(p)),
    readText: async (p) => fs.readFileSync(abs(p), 'utf8'),
    writeText: async (p, text) => {
      fs.mkdirSync(path.dirname(abs(p)), { recursive: true });
      fs.writeFileSync(abs(p), text, 'utf8');
    },
    stripFrontmatter: stripFrontmatter,
    hash: hash,
    onIndex: (id, rec) => { idx.set(id, rec); }
  };
}

test('07 临时 vault 端到端：命中 / 悬空 / 重复三种引用一次拉全', async () => {
  const root = mkTemp();
  try {
    fs.writeFileSync(path.join(root, '已有笔记.md'),
      '---\nima_note_id: "111"\n---\n\n已有内容', 'utf8');
    const index = ni.buildFromFiles([{ path: '已有笔记.md', text: fs.readFileSync(path.join(root, '已有笔记.md'), 'utf8') }]);
    const deps = depsFor(root, doc([
      { text: '指向已有：' }, link('111', '已有笔记'),
      { text: '；指向悬空：' }, link('999', '未归档笔记'),
      { text: '；再指一次：' }, link('111', '已有笔记')
    ]), index);

    const r = await np.pullNoteFile(deps, { mediaId: 'note_uid_222', title: '来源笔记', kbName: '测试库' }, '来源笔记.md');
    const text = fs.readFileSync(path.join(root, '来源笔记.md'), 'utf8');

    assert.strictEqual(r.result, 'created');
    assert.match(text, /\[\[已有笔记\]\]/);
    assert.match(text, /\[\[未归档笔记\]\]/);
    assert.strictEqual((text.match(/\[\[已有笔记\]\]/g) || []).length, 2);
    assert.deepStrictEqual(r.unresolved.map(x => x.docId), ['999']);
    assert.match(text, /ima_note_id: "222"/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('08 本地同名不同内容 -> conflict，文件一个字节不改', async () => {
  const root = mkTemp();
  try {
    const original = '我本地的修改，不能被覆盖';
    fs.writeFileSync(path.join(root, '来源笔记.md'), original, 'utf8');
    const deps = depsFor(root, doc([{ text: '远端正文' }]));
    const r = await np.pullNoteFile(deps, { mediaId: 'note_uid_222', title: '来源笔记' }, '来源笔记.md');
    assert.strictEqual(r.result, 'conflict');
    assert.strictEqual(fs.readFileSync(path.join(root, '来源笔记.md'), 'utf8'), original);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('09 本地同名同内容 -> same，不重写', async () => {
  const root = mkTemp();
  try {
    const fmt2 = doc([{ text: '同一份正文' }]);
    const deps1 = depsFor(root, fmt2);
    await np.pullNoteFile(deps1, { mediaId: 'note_uid_222', title: '来源笔记' }, '来源笔记.md');
    const before = fs.statSync(path.join(root, '来源笔记.md')).mtimeMs;
    const deps2 = depsFor(root, fmt2);
    const r = await np.pullNoteFile(deps2, { mediaId: 'note_uid_222', title: '来源笔记' }, '来源笔记.md');
    assert.strictEqual(r.result, 'same');
    assert.strictEqual(fs.statSync(path.join(root, '来源笔记.md')).mtimeMs, before);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('10 索引为空/加载失败不拖死拉取：降级为悬空链', async () => {
  const root = mkTemp();
  try {
    const deps = depsFor(root, doc([link('111', '已有笔记')]), new ni.NoteIndex());
    const r = await np.pullNoteFile(deps, { mediaId: 'note_uid_333', title: '来源' }, '来源.md');
    const text = fs.readFileSync(path.join(root, '来源.md'), 'utf8');
    assert.strictEqual(r.result, 'created');
    assert.match(text, /\[\[已有笔记\]\]/);
    assert.strictEqual(r.unresolved.length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('11 目标名含 | [ ] # 降级为 markdown 链接，不产坏 wikilink', async () => {
  const root = mkTemp();
  try {
    const deps = depsFor(root, doc([link('444', 'Draft [v2] #1')]), new ni.NoteIndex());
    await np.pullNoteFile(deps, { mediaId: 'note_uid_444', title: '来源' }, '来源.md');
    const text = fs.readFileSync(path.join(root, '来源.md'), 'utf8');
    assert.ok(!/\[\[Draft/.test(text));
    assert.match(text, /\[Draft \\\[v2\\\] #1\]\(/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('12 缺失偏 text 时悬空引用降级纯文本', async () => {
  const root = mkTemp();
  try {
    const deps = depsFor(root, doc([link('555', '未归档笔记')]));
    deps.missing = 'text';
    await np.pullNoteFile(deps, { mediaId: 'note_uid_555', title: '来源' }, '来源.md');
    const text = fs.readFileSync(path.join(root, '来源.md'), 'utf8');
    assert.match(text, /未归档笔记/);
    assert.ok(!text.includes('[['));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('13 非笔记条目(无 note_id)直接报错，不写半截文件', async () => {
  const root = mkTemp();
  try {
    const deps = depsFor(root, doc([]));
    await assert.rejects(
      () => np.pullNoteFile(deps, { mediaId: 'markdown_x_1', title: 'x' }, 'x.md'),
      /缺少 note_id/
    );
    assert.strictEqual(fs.existsSync(path.join(root, 'x.md')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('14 frontmatter 带 media_id / kb，供索引重建', () => {
  const fm = np.frontmatterFor({ mediaId: 'note_uid_9', kbName: '库"名' }, '9');
  assert.match(fm, /ima_note_id: "9"/);
  assert.match(fm, /ima_media_id: "note_uid_9"/);
  assert.match(fm, /ima_kb: "库\\"名"/);
});
