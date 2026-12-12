'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const notePush = require('../note-push.js');
const { PushRecords, conflictTitle, safeTitle } = require('../push-records.js');

/* 假 CGI: 内容按字符串存, get_doc 原样读回; 可注入故障与外部改动 */
function fakeCgi(opts) {
  const o = opts || {};
  const docs = new Map();
  const calls = [];
  let seq = 0;
  const now = 1700000000000;
  const call = async (action, body) => {
    calls.push(action);
    if (action === 'get_doc') {
      if (o.failGetDoc) return { code: o.failGetDoc, msg: 'boom' };
      const id = String((body && body.docid) || '');
      const d = docs.get(id);
      if (!d) return { code: 100006, msg: 'GetDoc doc is delete' };
      return {
        code: 0,
        docid: id,
        doc_ver: { doc_ver: d.version },
        doc_info: {
          basic_info: { version: d.version, basic_info: { docid: id, title: d.title, create_time: now, modify_time: d.modifyTime, summary: '' } },
          content_info: { content_info: { content: d.content } }
        }
      };
    }
    if (action === 'add_doc') {
      const id = 'note-' + (++seq);
      const info = body.doc_info.basic_info.basic_info;
      const content = body.doc_info.content_info.content_info.content;
      docs.set(id, { title: info.title, content: content, version: 'v1', modifyTime: now });
      return { code: 0, docid: id, doc_ver: { doc_ver: 'v1' } };
    }
    if (action === 'set_doc') {
      const id = String(body.docid);
      const content = body.doc_info.content_info.content_info.content;
      const prev = docs.get(id);
      docs.set(id, { title: prev ? prev.title : '', content: content, version: 'v2', modifyTime: now + 1 });
      return { code: 0, docid: id, doc_ver: { doc_ver: 'v2' } };
    }
    return { code: 500, msg: 'unknown action ' + action };
  };
  return { call, docs, calls };
}

function memGuard(seed) {
  const docs = new Map(Object.entries(seed || {}));
  const seq = new Map();
  return {
    docs,
    async get(id) { return docs.get(String(id)) || null; },
    async put(id, rec) { docs.set(String(id), rec); },
    async drop(id) { docs.delete(String(id)); },
    async nextConflictTitle(src, base) {
      const n = (seq.get(src) || 0) + 1;
      seq.set(src, n);
      return '【冲突笔记】' + base + (n > 1 ? '-' + n : '');
    }
  };
}

test('情形1 无记录: 视为冲突, 原笔记不动, 另存一份', async () => {
  const cgi = fakeCgi();
  cgi.docs.set('doc-1', { title: '甲', content: '[]', version: 'v0', modifyTime: 1 });
  const guard = memGuard();
  const r = await notePush.pushNote({
    call: cgi.call, markdown: '新正文', title: '甲', existing: { docId: 'doc-1' }, guard
  });
  assert.strictEqual(r.mode, 'conflict');
  assert.strictEqual(r.reason, 'no_record');
  assert.strictEqual(r.originalNoteId, 'doc-1');
  assert.strictEqual(cgi.docs.get('doc-1').content, '[]');
  assert.ok(!cgi.calls.includes('set_doc'));
  assert.ok(cgi.calls.includes('add_doc'));
  assert.ok(guard.docs.has(r.noteId));
});

test('情形2 记录一致: 直接 set_doc 覆盖', async () => {
  const cgi = fakeCgi();
  const remote = JSON.stringify([{ id: 'a', type: 'p', children: [{ text: '旧' }] }]);
  cgi.docs.set('doc-1', { title: '甲', content: remote, version: 'v0', modifyTime: 1 });
  const guard = memGuard({ 'doc-1': { hash: notePush.canonicalDocHash(remote), at: 'x' } });
  const r = await notePush.pushNote({
    call: cgi.call, markdown: '新正文', title: '甲', existing: { docId: 'doc-1' }, guard
  });
  assert.strictEqual(r.mode, 'set');
  assert.strictEqual(r.noteId, 'doc-1');
  assert.ok(cgi.calls.includes('set_doc'));
  assert.ok(!cgi.calls.includes('add_doc'));
  assert.strictEqual(guard.docs.get('doc-1').hash, notePush.canonicalDocHash(cgi.docs.get('doc-1').content));
});

test('情形3 记录不一致: 远端被改过, 冲突另存, 原笔记保内容', async () => {
  const cgi = fakeCgi();
  const remote = JSON.stringify([{ id: 'a', type: 'p', children: [{ text: '远端改成了这句' }] }]);
  cgi.docs.set('doc-1', { title: '甲', content: remote, version: 'v0', modifyTime: 1 });
  const guard = memGuard({ 'doc-1': { hash: notePush.canonicalDocHash(JSON.stringify([{ text: '上次推的' }])), at: 'x' } });
  const r = await notePush.pushNote({
    call: cgi.call, markdown: '本地新正文', title: '甲', existing: { docId: 'doc-1' }, guard
  });
  assert.strictEqual(r.mode, 'conflict');
  assert.strictEqual(r.reason, 'remote_changed');
  assert.strictEqual(cgi.docs.get('doc-1').content, remote);
  assert.ok(!cgi.calls.includes('set_doc'));
});

test('情形4 拉取失败: 视为冲突, 不覆盖原笔记', async () => {
  const cgi = fakeCgi({ failGetDoc: 500 });
  cgi.docs.set('doc-1', { title: '甲', content: '[]', version: 'v0', modifyTime: 1 });
  const guard = memGuard({ 'doc-1': { hash: 'whatever', at: 'x' } });
  const r = await notePush.pushNote({
    call: cgi.call, markdown: '本地正文', title: '甲', existing: { docId: 'doc-1' }, guard
  });
  assert.strictEqual(r.mode, 'conflict');
  assert.strictEqual(r.reason, 'fetch_failed');
  assert.ok(!cgi.calls.includes('set_doc'));
  assert.ok(cgi.calls.includes('add_doc'));
});

test('情形5 同一篇连续冲突两次: 第二篇冲突笔记不同名', async () => {
  const cgi = fakeCgi();
  cgi.docs.set('doc-1', { title: '甲', content: '[]', version: 'v0', modifyTime: 1 });
  const guard = memGuard();
  const a = await notePush.pushNote({ call: cgi.call, markdown: 'v1', title: '甲', existing: { docId: 'doc-1' }, guard });
  const b = await notePush.pushNote({ call: cgi.call, markdown: 'v2', title: '甲', existing: { docId: 'doc-1' }, guard });
  assert.strictEqual(a.mode, 'conflict');
  assert.strictEqual(b.mode, 'conflict');
  assert.notStrictEqual(a.title, b.title);
  assert.notStrictEqual(a.noteId, b.noteId);
});

test('远端已删除(100006): 默认跳过重建, Force 才重建', async () => {
  /* 4M: 远端 100006 不再静默重建 —— 默认本轮 skipped, 只有 force 才重建 */
  const cgi = fakeCgi();
  const guard = memGuard({ 'doc-gone': { hash: 'h', at: 'x' } });
  const r = await notePush.pushNote({
    call: cgi.call, markdown: '重建正文', title: '甲', existing: { docId: 'doc-gone' }, guard
  });
  assert.strictEqual(r.mode, 'skipped');
  assert.strictEqual(r.reason, 'deleted_remote');
  assert.ok(!cgi.calls.includes('add_doc'), '默认不得重建');
  assert.strictEqual(cgi.docs.get('doc-gone'), undefined);

  const cgi2 = fakeCgi();
  const guard2 = memGuard({ 'doc-gone': { hash: 'h', at: 'x' } });
  const r2 = await notePush.pushNote({
    call: cgi2.call, markdown: '重建正文', title: '甲', existing: { docId: 'doc-gone' }, guard: guard2, force: true
  });
  assert.strictEqual(r2.mode, 'add');
  assert.ok(!guard2.docs.has('doc-gone'));
  assert.ok(guard2.docs.has(r2.noteId));
});

test('新笔记: 无记录也走 add_doc, 不受冲突逻辑影响', async () => {
  const cgi = fakeCgi();
  const guard = memGuard();
  const r = await notePush.pushNote({ call: cgi.call, markdown: '全新', title: '乙', guard });
  assert.strictEqual(r.mode, 'add');
  assert.strictEqual(cgi.calls[0], 'add_doc');
  assert.ok(!cgi.calls.includes('set_doc'));
});

test('正文指纹: 键序无关, 内容变化即变', () => {
  const a = [{ id: 'x', type: 'p', children: [{ text: '甲' }] }];
  const b = [{ children: [{ text: '甲' }], type: 'p', id: 'x' }];
  const c = [{ id: 'x', type: 'p', children: [{ text: '乙' }] }];
  assert.strictEqual(notePush.canonicalDocHash(a), notePush.canonicalDocHash(JSON.stringify(b)));
  assert.notStrictEqual(notePush.canonicalDocHash(a), notePush.canonicalDocHash(c));
});

test('冲突标题: 非法字符清洗 + 时间戳口径', () => {
  const at = new Date(2026, 11, 11, 9, 5, 0);
  assert.strictEqual(conflictTitle('a/b|c', at), '【冲突笔记】a b c-20261211-0905');
  assert.strictEqual(safeTitle('   '), '笔记');
});

test('本地记录: 落盘后可重新读回, 冲突序号持久化', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ima-rec-'));
  const file = path.join(dir, 'push-records.json');
  try {
    const at = new Date(2026, 11, 11, 9, 5, 0);
    const s1 = new PushRecords(file);
    s1.put('doc-1', { hash: 'h1', at: 'now', modifyTime: 7 });
    const t1 = s1.nextConflictTitle('doc-1', '甲', at);
    const t2 = s1.nextConflictTitle('doc-1', '甲', at);
    assert.notStrictEqual(t1, t2);
    assert.ok(t2.endsWith('-2'));

    const s2 = new PushRecords(file);
    assert.strictEqual(s2.get('doc-1').hash, 'h1');
    const t3 = s2.nextConflictTitle('doc-1', '甲', at);
    assert.ok(t3.endsWith('-3'));
    s2.drop('doc-1');
    assert.strictEqual(new PushRecords(file).get('doc-1'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
