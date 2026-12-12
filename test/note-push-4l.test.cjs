'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const notePush = require('../note-push.js');
const { PushRecords, LAST_CONFLICTS_MAX } = require('../push-records.js');

const NOW = 1700000000000;

/* 可控制 folder_id / 正文是否为空的假 CGI */
function makeCgi(seed) {
  const docs = new Map(Object.entries(seed || {}));
  const calls = [];
  let seq = 0;
  return {
    docs,
    calls,
    async call(action, body) {
      calls.push({ action, body });
      if (action === 'get_doc') {
        const id = String((body && body.docid) || '');
        const d = docs.get(id);
        if (!d || d.deleted) return { code: 100006, msg: 'GetDoc doc is delete' };
        const info = {
          docid: id, title: d.title || '', create_time: NOW,
          modify_time: d.modifyTime || NOW, summary: ''
        };
        if (d.folderId !== undefined) info.folder_id = d.folderId;
        if (d.folderName !== undefined) info.folder_name = d.folderName;
        if (d.status !== undefined) info.status = d.status;
        return {
          code: 0,
          doc_ver: { doc_ver: d.version || 'v1' },
          doc_info: {
            basic_info: { version: d.version || 'v1', basic_info: info },
            content_info: { content_info: { content: d.content } }
          }
        };
      }
      if (action === 'add_doc') {
        const id = 'note-' + (++seq);
        const bi = body.doc_info.basic_info.basic_info;
        docs.set(id, {
          title: bi.title, content: body.doc_info.content_info.content_info.content,
          version: 'v1', modifyTime: NOW
        });
        return { code: 0, docid: id, doc_ver: { doc_ver: 'v1' } };
      }
      if (action === 'set_doc') {
        const id = String(body.docid);
        const prev = docs.get(id) || {};
        docs.set(id, Object.assign({}, prev, {
          content: body.doc_info.content_info.content_info.content,
          version: 'v2', modifyTime: NOW + 1
        }));
        return { code: 0, docid: id, doc_ver: { doc_ver: 'v2' } };
      }
      return { code: 500, msg: 'unknown ' + action };
    }
  };
}

function makeGuard(seed) {
  const docs = new Map(Object.entries(seed || {}));
  const events = [];
  return {
    docs,
    events,
    async get(id) { return docs.get(String(id)) || null; },
    async put(id, rec) { docs.set(String(id), rec); },
    async drop(id) { docs.delete(String(id)); },
    async nextConflictTitle(src, base) { return '【冲突笔记】' + base; },
    async recordConflict(entry) { events.push(entry); }
  };
}

function fmt(markdown) {
  return JSON.stringify(notePush.markdownToFmt2(markdown));
}

test('4L-1 两次渲染节点 id 不同, semantic hash 相同', () => {
  let a = 0;
  const one = notePush.markdownToFmt2('第一段\n\n第二段 [[目标]]', { nextId: () => 'id-a-' + (++a) });
  a = 0;
  const two = notePush.markdownToFmt2('第一段\n\n第二段 [[目标]]', { nextId: () => 'id-b-' + (++a) });
  const idsOne = JSON.stringify(one).match(/"id":"[^"]+"/g).join('');
  const idsTwo = JSON.stringify(two).match(/"id":"[^"]+"/g).join('');
  assert.notStrictEqual(idsOne, idsTwo, '节点 id 必须不同');
  assert.strictEqual(notePush.canonicalDocHash(JSON.stringify(one)),
    notePush.canonicalDocHash(JSON.stringify(two)));
  assert.strictEqual(notePush.DOC_HASH_VERSION, 2);
});

test('4L-2 成员判定已移出库 + 正文未变: 只重挂库, 不 set_doc, 不新建', async () => {
  const oldContent = fmt('旧正文');
  const cgi = makeCgi({
    'doc-1': { title: '甲', content: oldContent, folderId: '', folderName: '', version: 'v1' }
  });
  const guard = makeGuard({
    'doc-1': { hash: notePush.canonicalDocHash(oldContent), v: 2, at: 'x' }
  });
  let attached = 0;
  const r = await notePush.pushNote({
    call: cgi.call, markdown: '旧正文', title: '甲', existing: { docId: 'doc-1' },
    bodyUnchanged: true, guard, isInKb: async () => false,
    attach: async (id) => { attached++; assert.strictEqual(id, 'doc-1'); return { ok: true, code: 0 }; }
  });
  assert.strictEqual(r.mode, 'reattached');
  assert.strictEqual(r.reason, 'kb_removed');
  assert.strictEqual(attached, 1);
  assert.ok(!cgi.calls.some((c) => c.action === 'set_doc'));
  assert.ok(!cgi.calls.some((c) => c.action === 'add_doc'));
});

test('4L-3 成员判定已移出库 + 正文变了: 重挂库 + set_doc, 不冲突', async () => {
  const oldContent = fmt('旧正文');
  const cgi = makeCgi({
    'doc-1': { title: '甲', content: oldContent, folderId: '', folderName: '', version: 'v1' }
  });
  const guard = makeGuard({ 'doc-1': { hash: notePush.canonicalDocHash(oldContent), v: 2 } });
  let attached = 0;
  const r = await notePush.pushNote({
    call: cgi.call, markdown: '新正文', title: '甲', existing: { docId: 'doc-1' },
    bodyUnchanged: false, guard, isInKb: async () => false,
    attach: async () => { attached++; return { ok: true, code: 0 }; }
  });
  assert.strictEqual(r.mode, 'rewritten');
  assert.strictEqual(attached, 1);
  assert.strictEqual(cgi.calls.filter((c) => c.action === 'set_doc').length, 1);
  assert.strictEqual(cgi.calls.filter((c) => c.action === 'add_doc').length, 0);
});

test('4L-4 远端正文为空: 重写不冲突', async () => {
  const cgi = makeCgi({
    'doc-1': { title: '甲', content: '', folderId: '7537096579374155', folderName: 'test', version: 'v1' }
  });
  const guard = makeGuard({ 'doc-1': { hash: 'old', v: 2 } });
  let attached = 0;
  const r = await notePush.pushNote({
    call: cgi.call, markdown: '新正文', title: '甲', existing: { docId: 'doc-1' },
    bodyUnchanged: true, guard,
    attach: async () => { attached++; return { ok: true, code: 0 }; }
  });
  assert.strictEqual(r.mode, 'rewritten');
  assert.strictEqual(r.reason, 'empty_remote');
  assert.strictEqual(attached, 1);
  assert.ok(!cgi.calls.some((c) => c.action === 'add_doc'));
});

test('4L-5 正文变了, 远端 semantic hash 与基线一致: set_doc, 不冲突', async () => {
  const remote = fmt('旧正文');
  const cgi = makeCgi({
    'doc-1': { title: '甲', content: remote, folderId: '7537096579374155', version: 'v1' }
  });
  const guard = makeGuard({ 'doc-1': { hash: notePush.canonicalDocHash(remote), v: 2 } });
  const r = await notePush.pushNote({
    call: cgi.call, markdown: '新正文', title: '甲', existing: { docId: 'doc-1' },
    bodyUnchanged: false, guard
  });
  assert.strictEqual(r.mode, 'set');
  assert.strictEqual(cgi.calls.filter((c) => c.action === 'set_doc').length, 1);
  assert.ok(!cgi.calls.some((c) => c.action === 'add_doc'));
});

test('4L-6 正文变了, 远端 semantic hash 不同: 真冲突另存', async () => {
  const remote = fmt('远端被改');
  const cgi = makeCgi({
    'doc-1': { title: '甲', content: remote, folderId: '7537096579374155', version: 'v1' }
  });
  const guard = makeGuard({ 'doc-1': { hash: notePush.canonicalDocHash(fmt('基线')), v: 2 } });
  const r = await notePush.pushNote({
    call: cgi.call, markdown: '新正文', title: '甲', existing: { docId: 'doc-1' },
    bodyUnchanged: false, guard
  });
  assert.strictEqual(r.mode, 'conflict');
  assert.strictEqual(r.reason, 'remote_changed');
  assert.strictEqual(r.reasonText, '远端被改');
  assert.strictEqual(guard.events.length, 1);
  assert.strictEqual(guard.events[0].reason, 'remote_changed');
  assert.ok(cgi.calls.some((c) => c.action === 'add_doc'));
});

test('4L-7 旧 v1 记录 + 正文未变 + 远端 id 变了: 收养为 v2, 不冲突', async () => {
  const oldRemote = fmt('正文');
  const renamed = JSON.stringify(JSON.parse(oldRemote).map((n) => Object.assign({}, n, { id: 'new-id' })));
  const cgi = makeCgi({
    'doc-1': { title: '甲', content: renamed, folderId: '7537096579374155', version: 'v1' }
  });
  const oldHash = notePush.canonicalDocHash(oldRemote);
  const guard = makeGuard({ 'doc-1': { hash: oldHash, at: 'x' } });
  const r = await notePush.pushNote({
    call: cgi.call, markdown: '正文', title: '甲', existing: { docId: 'doc-1' },
    bodyUnchanged: true, guard
  });
  assert.strictEqual(r.mode, 'adopted');
  assert.strictEqual(guard.docs.get('doc-1').v, 2);
  assert.strictEqual(guard.docs.get('doc-1').hash, notePush.canonicalDocHash(renamed));
  assert.ok(!cgi.calls.some((c) => c.action === 'set_doc'));
  assert.ok(!cgi.calls.some((c) => c.action === 'add_doc'));
});

test('4L-8 完全无记录 + 正文变了: 仍按 4B 冲突', async () => {
  const cgi = makeCgi({
    'doc-1': { title: '甲', content: fmt('远端'), folderId: '7537096579374155', version: 'v1' }
  });
  const guard = makeGuard();
  const r = await notePush.pushNote({
    call: cgi.call, markdown: '新正文', title: '甲', existing: { docId: 'doc-1' },
    bodyUnchanged: false, guard
  });
  assert.strictEqual(r.mode, 'conflict');
  assert.strictEqual(r.reason, 'no_record');
  assert.strictEqual(r.reasonText, '本地无推送记录');
});

test('4L-9 远端 100006: 默认跳过重建, Force 才重建', async () => {
  /* 4M: 100006 默认 skipped, 文案「已跳过重建」; 只有 force 才走 add 重建 */
  const cgi = makeCgi({});
  const guard = makeGuard({ 'doc-1': { hash: 'x', v: 2 } });
  const r = await notePush.pushNote({
    call: cgi.call, markdown: '正文', title: '甲', existing: { docId: 'doc-1' },
    bodyUnchanged: false, guard
  });
  assert.strictEqual(r.mode, 'skipped');
  assert.strictEqual(r.reason, 'deleted_remote');
  assert.strictEqual(r.reasonText, '远端已删除，已跳过重建');
  assert.ok(!cgi.calls.some((c) => c.action === 'add_doc'), '默认不得重建');

  const cgi2 = makeCgi({});
  const guard2 = makeGuard({ 'doc-1': { hash: 'x', v: 2 } });
  const r2 = await notePush.pushNote({
    call: cgi2.call, markdown: '正文', title: '甲', existing: { docId: 'doc-1' },
    bodyUnchanged: false, guard: guard2, force: true
  });
  assert.strictEqual(r2.mode, 'add');
  assert.strictEqual(r2.reason, 'deleted_remote');
  assert.strictEqual(r2.reasonText, '远端已删除，已重建');
  assert.ok(cgi2.calls.some((c) => c.action === 'add_doc'), 'Force 必须重建');
});

test('4L-10 reason 中文映射: 四态文案互不混用', () => {
  assert.strictEqual(notePush.conflictReasonText('remote_changed'), '远端被改');
  assert.strictEqual(notePush.conflictReasonText('no_record'), '本地无推送记录');
  assert.strictEqual(notePush.conflictReasonText('fetch_failed'), '拉取原文失败');
  assert.strictEqual(notePush.conflictReasonText('kb_removed'), '远端已从知识库移除，已重新入库');
  assert.strictEqual(notePush.conflictReasonText('already_in_kb'), '已在库，已更新正文');
  assert.strictEqual(notePush.conflictReasonText('empty_remote'), '远端正文为空，已重写');
  assert.strictEqual(notePush.conflictReasonText('deleted_remote'), '远端已删除，已跳过重建');
  /* 4M 判据4: 四种状态必须是四条不同中文文案, 不得都叫「冲突」 */
  const four = ['kb_removed', 'already_in_kb', 'deleted_remote', 'remote_changed']
    .map((r) => notePush.conflictReasonText(r));
  assert.strictEqual(new Set(four).size, 4, '四态文案必须互不相同');
});

test('4L-11 lastConflicts 追加并封顶 50 条', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ima-4l-'));
  const file = path.join(dir, 'push-records.json');
  try {
    const pr = new PushRecords(file);
    for (let i = 0; i < LAST_CONFLICTS_MAX + 7; i++) {
      pr.recordConflict({ docId: 'd' + i, reason: 'remote_changed', path: 'p' + i, title: 't' + i });
    }
    const again = new PushRecords(file);
    assert.strictEqual(again.data.lastConflicts.length, LAST_CONFLICTS_MAX);
    assert.strictEqual(again.data.lastConflicts[0].docId, 'd' + (LAST_CONFLICTS_MAX + 6));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
