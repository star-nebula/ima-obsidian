'use strict';

const test = require('node:test');
const assert = require('node:assert');
const ni = require('../note-index.js');

const FM = (id) => '---\nima_note_id: "' + id + '"\n---\n\n正文';

test('01 frontmatter 读取引号与非引号两种写法', () => {
  assert.strictEqual(ni.frontmatterField(FM('7536'), 'ima_note_id'), '7536');
  assert.strictEqual(ni.frontmatterField('---\nima_note_id: abc\n---\n', 'ima_note_id'), 'abc');
  assert.strictEqual(ni.frontmatterField('没有 frontmatter', 'ima_note_id'), null);
});

test('02 media_id 提取 note_id 与笔记判定', () => {
  assert.strictEqual(ni.noteIdFromMediaId('note_c3cc_7473368915793398'), '7473368915793398');
  assert.strictEqual(ni.noteIdFromMediaId('note_cls1_c3cca99d90534b9a14ccd5f3f55606f8_7537047359215261'), '7537047359215261');
  assert.strictEqual(ni.noteIdFromMediaId('markdown_c3cc_abc'), '');
  assert.strictEqual(ni.isNoteEntry({ mediaType: 11, mediaId: 'note_x_1' }), true);
  assert.strictEqual(ni.isNoteEntry({ mediaType: 7, mediaId: 'markdown_x_1' }), false);
});

test('03 从文件列表建索引：docId -> 路径/标题', () => {
  const idx = ni.buildFromFiles([
    { path: '笔记/目标笔记B.md', text: FM('7536747403565698') },
    { path: '普通笔记.md', text: '没有 id' },
    { path: '表格.csv', text: FM('9') }
  ]);
  assert.strictEqual(idx.size(), 1);
  assert.deepStrictEqual(idx.get('7536747403565698'), { title: '目标笔记B', path: '笔记/目标笔记B.md' });
  assert.strictEqual(idx.get('9'), null);
});

test('04 索引 JSON 往返与版本校验', () => {
  const idx = new ni.NoteIndex();
  idx.set('1', { title: 'A', path: 'A.md' });
  const back = ni.NoteIndex.fromJSON(JSON.stringify(idx.toJSON()));
  assert.deepStrictEqual(back.get('1'), { title: 'A', path: 'A.md' });
  assert.throws(() => ni.NoteIndex.fromJSON('{"version":99,"entries":{}}'), /版本或结构不符/);
  assert.throws(() => ni.NoteIndex.fromJSON('{坏 json'), SyntaxError);
});

test('05 路径改名后索引失效可判定，重建后指向新名', () => {
  const idx = new ni.NoteIndex();
  idx.set('1', { title: '旧名', path: '旧名.md' });
  assert.strictEqual(ni.isStale(idx, (p) => p === '旧名.md'), false);
  assert.strictEqual(ni.isStale(idx, (p) => p === '新名.md'), true);
  const rebuilt = ni.buildFromFiles([{ path: '新名.md', text: FM('1') }]);
  assert.deepStrictEqual(rebuilt.get('1'), { title: '新名', path: '新名.md' });
});

test('06 空白与坏记录不写进索引', () => {
  const idx = new ni.NoteIndex();
  idx.set('', { title: 'x', path: 'x.md' });
  idx.set('2', null);
  idx.set('3', { title: 'y', path: '' });
  assert.strictEqual(idx.size(), 0);
});
