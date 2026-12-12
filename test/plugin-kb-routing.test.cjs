'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const path = require('node:path');
const crypto = require('node:crypto');
const notePush = require('../note-push.js');

const ROOT = path.resolve(__dirname, '..');
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.now();

const notices = [];

function loadPluginClass() {
  const fake = {
    Plugin: class {},
    PluginSettingTab: class {},
    Setting: class {},
    Notice: class { constructor(msg) { notices.push(String(msg)); } },
    Modal: class {},
    requestUrl: async () => ({})
  };
  const original = Module._load;
  Module._load = function (request) {
    if (request === 'obsidian') return fake;
    return original.apply(this, arguments);
  };
  try {
    delete require.cache[require.resolve(path.join(ROOT, 'main.js'))];
    return require(path.join(ROOT, 'main.js'));
  } finally {
    Module._load = original;
  }
}

const PluginClass = loadPluginClass();

function validSession() {
  return {
    guid: 'g', userId: 'u', token: 't', refreshToken: 'r',
    tokenType: 1, idType: 2,
    tokenExpireAt: NOW + 2 * HOUR,
    refreshExpireAt: NOW + 30 * DAY
  };
}

function makeFile(filePath, content) {
  const name = filePath.split('/').pop();
  return {
    path: filePath,
    name: name,
    basename: name.replace(/\.[a-z0-9]+$/i, ''),
    content: content || '',
    stat: { size: Buffer.byteLength(content || '') }
  };
}

function makeVault(files) {
  const map = new Map(files.map((f) => [f.path, f]));
  const folders = new Set();
  return {
    getFiles: () => [...map.values()],
    getMarkdownFiles: () => [...map.values()].filter((f) => /\.md$/i.test(f.name)),
    getAbstractFileByPath: (p) => map.get(p) || (folders.has(p) ? { path: p, children: [] } : null),
    cachedRead: async (f) => f.content,
    readBinary: async (f) => Buffer.from(f.content || ''),
    create: async (p, text) => {
      const f = makeFile(p, text);
      map.set(p, f);
      return f;
    },
    createFolder: async (p) => { folders.add(p); },
    adapter: {
      exists: async (p) => map.has(p),
      read: async (p) => (map.get(p) || {}).content || '',
      write: async (p, text) => { map.set(p, makeFile(p, text)); },
      getBasePath: () => ROOT
    }
  };
}

function makePanel() {
  const messages = [];
  return {
    start() {},
    update() {},
    finish(msg, failed) { messages.push({ msg, failed: !!failed }); },
    idle() {},
    messages
  };
}

function makePlugin(over) {
  const o = over || {};
  const p = new PluginClass();
  p.manifest = { version: '0.8.0' };
  p.settings = Object.assign({
    clientId: '',
    apiKey: '',
    imaSession: validSession(),
    dirMappings: [],
    fileStates: {},
    runHistory: [],
    enablePush: true,
    enablePull: true
  }, o.settings || {});
  p.app = {
    vault: o.vault || makeVault([]),
    workspace: { getActiveFile: () => o.activeFile || null }
  };
  p.panel = makePanel();
  p.running = false;
  p.saveSettings = async () => {};
  p.saveData = async () => {};
  p._sessionDefaultPush = false;
  p._sessionDefaultPushKb = null;
  p._pushTargets = null;
  p._pushFiles = null;
  p._kbRoutingReady = false;
  p._kbRouteState = null;
  p._kbRuleResolution = null;
  return p;
}

function pushRule(dir, kbId, kbName, extra) {
  return Object.assign({
    dirs: [dir], dir: dir, kbId: kbId, kbName: kbName,
    kbIds: [kbId], kbNames: [kbName],
    direction: 'push', time: '', timerDone: ''
  }, extra || {});
}

function clearNotices() { notices.length = 0; }

function makeGuard() {
  return {
    get: async () => null,
    put: async () => {},
    drop: async () => {},
    nextConflictTitle: async (id) => '冲突-' + id
  };
}

/* 会话笔记写链: add_doc 建笔记, add_knowledge 挂库。返回调用记录便于断言 */
function makeSessionMock(opts) {
  const o = opts || {};
  const calls = [];
  const mock = {
    calls,
    cgi: async (action, body) => {
      calls.push({ action: action, body: body });
      if (action === 'add_doc') return { code: 0, docid: 'note-1', doc_info: { basic_info: { basic_info: { docid: 'note-1' } } } };
      if (action === 'set_doc') return { code: 0 };
      if (action === 'get_doc') {
        if (typeof o.getDoc === 'function') return o.getDoc(body);
        return { code: 0, doc_info: { content_info: { content_info: { content: '[]' } } } };
      }
      return { code: 0 };
    },
    path: async (p, body) => {
      calls.push({ action: p.split('/').pop(), body: body });
      if (p.indexOf('add_knowledge') >= 0)
        return o.addKnowledge || { code: 0 };
      return { code: 0 };
    }
  };
  return mock;
}

function wireSession(p, mock) {
  p.imaCgi = mock.cgi;
  p.imaCgiPath = mock.path;
  p.pushGuard = makeGuard;
}

test('4I-1: 两套凭据都在时设置/解析只走会话列表，不出现 OpenAPI id', async () => {
  const p = makePlugin({
    settings: {
      clientId: 'cid', apiKey: 'key',
      dirMappings: [pushRule('Notes', '7537096579374155', 'test')]
    }
  });
  p.listSessionKbs = async () => [{ id: '7537096579374155', name: 'test' }];
  let openapiCalls = 0;
  p.api = {
    listAddableKBs: async () => {
      openapiCalls++;
      return [{ id: 'ima_kb_0qTezqy4', name: 'test' }];
    }
  };

  const res = await p.loadKbListForRoute();
  assert.strictEqual(res.route, 'session');
  assert.deepStrictEqual(res.list, [{ id: '7537096579374155', name: 'test' }]);
  assert.strictEqual(openapiCalls, 0, '会话优先时不得请求 OpenAPI 库列表');

  const norm = await p.normalizeKbRouting({ force: true });
  assert.strictEqual(norm.route, 'session');
  assert.strictEqual(p.settings.dirMappings[0].kbId, '7537096579374155');
  assert.deepStrictEqual(p.settings.dirMappings[0].kbIds, ['7537096579374155']);
  assert.ok(!JSON.stringify(p.settings.dirMappings).includes('ima_kb_'));
});

test('4I-2: 旧 ima_kb_ 规则与 fileState 按同名归一到会话 id，首次推送写回新 id', async () => {
  const f = makeFile('Notes/路由笔记.md', '正文');
  const rule = pushRule('Notes', 'ima_kb_0qTezqy4', 'test', {
    kbIds: ['ima_kb_0qTezqy4'], kbNames: ['test']
  });
  const p = makePlugin({
    settings: {
      dirMappings: [rule],
      fileStates: {
        'Notes/路由笔记.md': {
          pushHash: 'old-hash', kbId: 'ima_kb_0qTezqy4', uploadedName: '路由笔记.md',
          mediaId: '', noteId: ''
        }
      }
    },
    vault: makeVault([f])
  });
  p.listSessionKbs = async () => [{ id: '7537096579374155', name: 'test' }];
  const mock = makeSessionMock();
  wireSession(p, mock);

  const norm = await p.normalizeKbRouting({ force: true });
  assert.strictEqual(norm.changed, true);
  assert.strictEqual(rule.kbId, '7537096579374155');
  assert.deepStrictEqual(rule.kbIds, ['7537096579374155']);

  const r = await p.pushFile(f, false, false);
  assert.strictEqual(r.result, 'created');
  const add = mock.calls.find((c) => c.action === 'add_doc');
  assert.ok(add, '旧 fileState 没有 noteId 时应走 add_doc');
  assert.strictEqual(add.body.knowledge_base_id, '7537096579374155');
  const st = p.settings.fileStates[f.path];
  assert.strictEqual(st.kbId, '7537096579374155');
  assert.strictEqual(st.noteId, 'note-1');
  assert.strictEqual(st.kbAttached, true);
});

test('4I-3: add_knowledge 非 0 时计 failed、errors 有内容、Notice 含「未挂入库」', async () => {
  const f = makeFile('Notes/挂库失败.md', '正文');
  const p = makePlugin({
    settings: { dirMappings: [] },
    vault: makeVault([f]),
    activeFile: f
  });
  p.listSessionKbs = async () => [{ id: '7537096579374155', name: '我的知识库' }];
  const mock = makeSessionMock({ addKnowledge: { code: 51, msg: '参数错误' } });
  wireSession(p, mock);
  clearNotices();

  await p.pushCurrent();
  assert.ok(notices.some((n) => n.includes('未挂入库')), 'Notice 必须明确提示未挂入库');
  assert.strictEqual(
    notices.filter((n) => n.includes('未挂入库')).length,
    1,
    '同一失败只能弹一次 Notice'
  );
  const st = p.settings.fileStates[f.path];
  assert.strictEqual(st.noteId, 'note-1', '失败时也要保留 noteId，避免下次重复建孤儿');
  assert.strictEqual(st.kbAttached, false);
  assert.strictEqual(st.kbId, '7537096579374155');

  const p2 = makePlugin({
    settings: {
      dirMappings: [pushRule('Notes', '7537096579374155', '我的知识库')],
      fileStates: {}
    },
    vault: makeVault([f])
  });
  p2.listSessionKbs = async () => [{ id: '7537096579374155', name: '我的知识库' }];
  p2.pushFile = async () => ({
    result: 'failed',
    error: '笔记已建但未挂入库（参数错误）'
  });
  await p2.runPush(p2.settings.dirMappings, 'b4i', true, { full: true });
  assert.strictEqual(p2.settings.lastPushResult.failed, 1);
  assert.ok(p2.settings.lastPushResult.errors.some((e) => e.includes('未挂入库')));
});

test('4I-4: 无规则 Push current note 先提示目标库名，并确实使用该库', async () => {
  const f = makeFile('随手记/无规则.md', '正文');
  const p = makePlugin({
    settings: { dirMappings: [] },
    vault: makeVault([f]),
    activeFile: f
  });
  p.listSessionKbs = async () => [{ id: 'kb-default', name: '我的知识库' }];
  const mock = makeSessionMock();
  wireSession(p, mock);
  clearNotices();

  await p.pushCurrent();
  assert.ok(notices.some((n) => n.includes('将上传到「我的知识库」')), '无规则推送必须明确写出目标库名');
  const add = mock.calls.find((c) => c.action === 'add_doc');
  assert.ok(add, '应走 add_doc');
  assert.strictEqual(add.body.knowledge_base_id, 'kb-default');
  const attach = mock.calls.find((c) => c.action === 'add_knowledge');
  assert.ok(attach, '新笔记应尝试挂库');
  assert.strictEqual(attach.body.knowledge_base_id, 'kb-default');
});

test('4I-5: 路由不匹配的旧 id 不会传给 add_doc，而是明确报错', async () => {
  const f = makeFile('Notes/不匹配.md', '正文');
  const p = makePlugin({
    settings: {
      dirMappings: [pushRule('Notes', 'ima_kb_dead', '不存在的库', {
        kbIds: ['ima_kb_dead'], kbNames: ['不存在的库']
      })]
    },
    vault: makeVault([f])
  });
  p.listSessionKbs = async () => [{ id: '7537096579374155', name: 'test' }];
  const mock = makeSessionMock();
  wireSession(p, mock);

  await assert.rejects(
    () => p.pushFile(f, false, false),
    /不在当前扫码会话列表中/
  );
  assert.ok(!mock.calls.some((c) => c.action === 'add_doc'), '旧 id 绝不能继续下发 add_doc');
});

test('4I-6: 旧 fileState 已有 noteId 且 kbId 与当前会话不一致时，set_doc 后重挂库', async () => {
  const f = makeFile('Notes/旧孤儿.md', '正文');
  const oldId = 'ima_kb_0qTezqy4';
  const newId = '7537096579374155';
  const rule = pushRule('Notes', oldId, 'test', { kbIds: [oldId], kbNames: ['test'] });
  const p = makePlugin({
    settings: {
      dirMappings: [rule],
      fileStates: {
        'Notes/旧孤儿.md': {
          pushHash: 'old-hash', kbId: oldId, uploadedName: '旧孤儿.md',
          mediaId: '', noteId: 'note-old'
        }
      }
    },
    vault: makeVault([f])
  });
  p.listSessionKbs = async () => [{ id: newId, name: 'test' }];
  const mock = makeSessionMock();
  wireSession(p, mock);
  const notePush = require(path.join(ROOT, 'note-push.js'));
  p.pushGuard = () => ({
    get: async () => ({ hash: notePush.canonicalDocHash('[]') }),
    put: async () => {},
    drop: async () => {},
    nextConflictTitle: async (id) => '冲突-' + id
  });

  const r = await p.pushFile(f, false, false);
  assert.strictEqual(r.result, 'created');
  assert.ok(mock.calls.some((c) => c.action === 'set_doc'), '已有 noteId 应走 set_doc，不新建');
  const attach = mock.calls.find((c) => c.action === 'add_knowledge');
  assert.ok(attach, '旧通道 fileState 首次推送必须重挂库');
  assert.strictEqual(attach.body.knowledge_base_id, newId);
  const st = p.settings.fileStates[f.path];
  assert.strictEqual(st.kbId, newId);
  assert.strictEqual(st.noteId, 'note-old');
  assert.strictEqual(st.kbAttached, true);
});

test('4I-7: 批量推送挂库失败会弹 Notice，同时保留 failed/errors', async () => {
  const f = makeFile('Notes/批量孤儿.md', '正文');
  const p = makePlugin({
    settings: { dirMappings: [pushRule('Notes', '7537096579374155', '我的知识库')] },
    vault: makeVault([f])
  });
  p.listSessionKbs = async () => [{ id: '7537096579374155', name: '我的知识库' }];
  const mock = makeSessionMock({ addKnowledge: { code: 51, msg: '参数错误' } });
  wireSession(p, mock);
  clearNotices();

  await p.runPush(p.settings.dirMappings, 'b4i-notice', true, { full: true });
  assert.ok(
    notices.some((n) => n.includes('未挂入库') && n.includes('我的知识库')),
    '批量挂库失败必须弹 Notice，并写明库名'
  );
  assert.strictEqual(p.settings.lastPushResult.failed, 1);
  assert.ok(p.settings.lastPushResult.errors.some((e) => e.includes('未挂入库')));
});

test('4I: 会话过期且两套凭据都在时，解析退回 OpenAPI 并只给 ima_kb_ id', async () => {
  const p = makePlugin({
    settings: {
      clientId: 'cid', apiKey: 'key',
      imaSession: Object.assign({}, validSession(), { refreshExpireAt: NOW - 1 })
    }
  });
  let sessionCalls = 0;
  p.listSessionKbs = async () => { sessionCalls++; return [{ id: '7537096579374155', name: 'test' }]; };
  p.api = {
    listAddableKBs: async () => [{ id: 'ima_kb_0qTezqy4', name: 'test' }]
  };
  const res = await p.loadKbListForRoute();
  assert.strictEqual(res.route, 'openapi');
  assert.deepStrictEqual(res.list, [{ id: 'ima_kb_0qTezqy4', name: 'test' }]);
  assert.strictEqual(sessionCalls, 0);
});

function hashBody(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

test('4L-P1 folder_id 为空 + 正文未变: runPush 只重挂库, 不 set_doc/不新建/不冲突', async () => {
  const f = makeFile('samples/A-移动.md', '正文');
  const p = makePlugin({
    settings: {
      dirMappings: [pushRule('samples', '7537096579374155', 'test')],
      fileStates: {
        'samples/A-移动.md': {
          pushHash: hashBody('正文'), kbId: 'ima_kb_oldKb', kbAttached: false,
          noteId: '7537000000000001', uploadedName: 'A-移动.md'
        }
      }
    },
    vault: makeVault([f])
  });
  p.listSessionKbs = async () => [{ id: '7537096579374155', name: 'test' }];
  const mock = makeSessionMock({
    getDoc: () => ({
      code: 0,
      doc_ver: { doc_ver: 'v1' },
      doc_info: {
        basic_info: { basic_info: { docid: '7537000000000001', title: 'A-移动', folder_id: '', folder_name: '', modify_time: NOW } },
        content_info: { content_info: { content: JSON.stringify(notePush.markdownToFmt2('正文')) } }
      }
    })
  });
  wireSession(p, mock);
  clearNotices();

  await p.runPush(p.settings.dirMappings, 'b4l-moved', true, { full: true });

  const attachCalls = mock.calls.filter((c) => c.action === 'add_knowledge');
  assert.strictEqual(attachCalls.length, 1, '必须重新挂库一次');
  assert.strictEqual(mock.calls.filter((c) => c.action === 'set_doc').length, 0, '正文没变不得 set_doc');
  assert.strictEqual(mock.calls.filter((c) => c.action === 'add_doc').length, 0, '绝不能新建副本');
  assert.strictEqual(p.settings.lastPushResult.conflict, 0);
  assert.strictEqual(p.settings.lastPushResult.created, 0);
  assert.strictEqual(p.settings.fileStates[f.path].kbAttached, true);
  assert.ok(notices.some((n) => n.includes('远端已从知识库移除，已重新入库')));
  assert.ok(p.settings.lastPushResult.repairs.some((r) => r.reason === 'kb_removed'));
});

test('4L-P2 冲突时 lastPushResult.errors 逐篇带 path/name/reason/message', async () => {
  const f = makeFile('samples/B-冲突.md', '本地新正文');
  const p = makePlugin({
    settings: {
      dirMappings: [pushRule('samples', '7537096579374155', 'test')],
      fileStates: {
        'samples/B-冲突.md': {
          pushHash: hashBody('旧正文'), kbId: '7537096579374155', kbAttached: true,
          noteId: '7537000000000002', uploadedName: 'B-冲突.md'
        }
      }
    },
    vault: makeVault([f])
  });
  p.listSessionKbs = async () => [{ id: '7537096579374155', name: 'test' }];
  const mock = makeSessionMock({
    getDoc: () => ({
      code: 0,
      doc_ver: { doc_ver: 'v1' },
      doc_info: {
        basic_info: { basic_info: { docid: '7537000000000002', title: 'B-冲突', folder_id: '7537096579374155', folder_name: 'test', modify_time: NOW } },
        content_info: { content_info: { content: JSON.stringify(notePush.markdownToFmt2('远端被改')) } }
      }
    })
  });
  wireSession(p, mock);
  clearNotices();

  await p.runPush(p.settings.dirMappings, 'b4l-conflict', true, { full: true });

  assert.strictEqual(p.settings.lastPushResult.conflict, 1);
  assert.strictEqual(p.settings.lastPushResult.conflicts.length, 1);
  assert.strictEqual(p.settings.lastPushResult.conflicts[0].reason, 'no_record');
  const line = p.settings.lastPushResult.errors.find((e) => e.includes('B-冲突.md'));
  assert.ok(line, 'errors 必须有该篇的条目');
  assert.ok(line.includes('本地无推送记录') && line.includes('reason=no_record') && line.includes('name='));
  assert.ok(notices.some((n) => n.includes('B-冲突 — 冲突原因（本地无推送记录）')));
});
