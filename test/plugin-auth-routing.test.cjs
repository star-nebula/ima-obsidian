'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const path = require('node:path');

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
  return {
    start() {},
    update() {},
    finish() {},
    idle() {}
  };
}

function makePlugin(over) {
  const o = over || {};
  const p = new PluginClass();
  p.manifest = { version: '0.7.0' };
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
  p._pushTargets = null;
  return p;
}

function pushRule(dir, kbId) {
  return { dirs: [dir], dir: dir, kbId: kbId || 'kb1', kbName: '我的知识库', direction: 'push', time: '', timerDone: '' };
}

function pullRule(dir, kbId) {
  return {
    dirs: [dir], dir: dir, kbId: kbId || 'kb1', kbName: '我的知识库',
    kbIds: [kbId || 'kb1'], kbNames: ['我的知识库'],
    direction: 'pull', time: '', timerDone: ''
  };
}

function clearNotices() { notices.length = 0; }

test('4F 判据1: 无凭据有会话时 pushAll 真正进入推送核心', async () => {
  const p = makePlugin({ settings: { dirMappings: [pushRule('Notes')] } });
  const calls = [];
  p.runPush = async (rules, batch, defer, opts) => { calls.push({ rules, defer, opts }); };
  clearNotices();
  await p.pushAll(false, 'b1');
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].rules.length, 1);
  assert.strictEqual(calls[0].opts.full, true);
  assert.strictEqual(p.running, false);
  assert.strictEqual(notices.length, 0);
});

test('4F 判据1: 无凭据有会话时 syncAll 推拉都执行且释放运行锁', async () => {
  const p = makePlugin({
    settings: { dirMappings: [pushRule('Notes'), pullRule('Inbox')] }
  });
  const calls = [];
  p.pushRulesOnly = async (rules, batch, defer, locked) => { calls.push({ dir: 'push', locked }); };
  p.pullRulesOnly = async (rules, batch, defer, locked) => { calls.push({ dir: 'pull', locked }); };
  p.finishBatchPanel = () => {};
  clearNotices();
  await p.syncAll();
  assert.deepStrictEqual(calls.map((x) => x.dir), ['push', 'pull']);
  assert.strictEqual(calls.every((x) => x.locked === true), true);
  assert.strictEqual(p.running, false);
  assert.strictEqual(notices.length, 0);
});

test('4F 判据1: 无凭据有会话时 pullAll 真正进入拉取核心', async () => {
  const p = makePlugin({ settings: { dirMappings: [pullRule('Inbox')] } });
  const calls = [];
  p.runPull = async (plan, batch, defer, opts) => { calls.push({ plan, defer, opts }); };
  clearNotices();
  await p.pullAll('b1');
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].plan[0].kbId, 'kb1');
  assert.strictEqual(calls[0].plan[0].dir, 'Inbox');
  assert.strictEqual(p.running, false);
  assert.strictEqual(notices.length, 0);
});

test('4F 判据1: 无凭据有会话时 pushCurrent 可上传普通笔记', async () => {
  const f = makeFile('Notes/普通笔记.md', '没有双链的普通笔记');
  const p = makePlugin({
    settings: { dirMappings: [pushRule('Notes')] },
    vault: makeVault([f]),
    activeFile: f
  });
  const calls = [];
  p.pushFile = async (file, force, saveNow) => { calls.push({ file, force, saveNow }); return { result: 'created', name: '普通笔记' }; };
  clearNotices();
  await p.pushCurrent();
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].file.path, 'Notes/普通笔记.md');
  assert.strictEqual(p.running, false);
});

test('4F 判据2: 未登录且无凭据时四个入口都提示扫码登录', async () => {
  const f = makeFile('Notes/普通笔记.md', '普通笔记');
  const p = makePlugin({
    settings: { imaSession: null, dirMappings: [pushRule('Notes'), pullRule('Inbox')] },
    vault: makeVault([f]),
    activeFile: f
  });
  let touched = 0;
  p.runPush = async () => { touched++; };
  p.runPull = async () => { touched++; };
  p.pushRulesOnly = async () => { touched++; };
  p.pullRulesOnly = async () => { touched++; };
  p.pushFile = async () => { touched++; return { result: 'created' }; };
  clearNotices();
  await p.pushAll(false, 'b1');
  await p.syncAll();
  await p.pullAll('b1');
  await p.pushCurrent();
  assert.strictEqual(touched, 0);
  assert.strictEqual(notices.length, 4);
  for (const n of notices) {
    assert.match(n, /扫码登录/);
    assert.doesNotMatch(n, /^知识库同步：请先在设置里填 Client ID \/ API Key$/);
  }
});

test('4F 判据1: 会话下普通 md 走 add_doc(fmt2)，不走 import_doc', async () => {
  const f = makeFile('Notes/普通笔记.md', '没有双链的普通笔记');
  const p = makePlugin({ vault: makeVault([f]) });
  p._sessionDefaultPush = true;
  p._pushFiles = null;
  p.listSessionKbs = async () => [{ id: 'kb1', name: '我的知识库' }];
  const calls = [];
  p.imaCgi = async (action, body) => {
    calls.push({ action, body });
    if (action === 'add_doc') return { code: 0, docid: 'note-1', doc_info: { basic_info: { basic_info: { docid: 'note-1' } } } };
    if (action === 'add_knowledge') return { code: 0 };
    if (action === 'get_doc') return { code: 0, doc_info: { content_info: { content_info: { content: '[]' } } } };
    return { code: 0 };
  };
  p.pushGuard = () => ({
    get: async () => null,
    put: async () => {},
    drop: async () => {},
    nextConflictTitle: async (id) => '冲突-' + id
  });
  p.imaCgiPath = async () => ({ code: 0 });
  const r = await p.pushFile(f, false, false);
  assert.strictEqual(r.result, 'created');
  const add = calls.find((c) => c.action === 'add_doc');
  assert.ok(add, 'add_doc 必须被调用');
  assert.strictEqual(add.body.knowledge_base_id, 'kb1');
  const content = add.body.doc_info.content_info.content_info.content;
  assert.match(String(content), /没有双链的普通笔记/);
  assert.ok(!calls.some((c) => c.action === 'import_doc'));
  assert.strictEqual(p.settings.fileStates[f.path].noteId, 'note-1');
});

test('4F 判据1: 会话下文件类条目不硬走 OpenAPI，返回 skipped', async () => {
  const f = { path: 'Notes/a.pdf', name: 'a.pdf', basename: 'a', stat: { size: 10 } };
  const p = makePlugin({ vault: makeVault([f]) });
  let called = 0;
  p.api = {};
  p.api.checkRepeatedNames = async () => { called++; return {}; };
  const r = await p.pushFile(f, false, false);
  assert.strictEqual(r.result, 'skipped');
  assert.strictEqual(called, 0);
});

test('4F 判据1: 会话列知识库条目支持文件夹递归与 limit=50', async () => {
  const p = makePlugin();
  const seen = [];
  p.imaCgiPath = async (action, body) => {
    seen.push(body);
    if (!body.folder_id) {
      return {
        code: 0, is_end: true, next_cursor: '',
        knowledge_list: [
          { media_id: 'folder_1', media_type: 99, title: '文件夹', folder_info: { folder_id: 'folder_1', name: '文件夹' } },
          { media_id: 'note_1', media_type: 11, title: '根笔记' }
        ]
      };
    }
    return {
      code: 0, is_end: true, next_cursor: '',
      knowledge_list: [{ media_id: 'note_2', media_type: 11, title: '子笔记' }]
    };
  };
  const list = await p.listSessionKnowledge('kb1');
  assert.strictEqual(list.length, 2);
  assert.deepStrictEqual(list.map((x) => x.title).sort(), ['子笔记', '根笔记']);
  assert.strictEqual(list.find((x) => x.title === '子笔记').folderPath, '文件夹');
  assert.ok(seen.every((b) => b.limit === 50));
  assert.ok(seen.some((b) => b.folder_id === 'folder_1'));
});

test('4F: listKbEntries 会话优先，过期且有凭据时退回 OpenAPI', async () => {
  const p = makePlugin();
  let sessionCalls = 0;
  let apiCalls = 0;
  p.listSessionKnowledge = async () => { sessionCalls++; return []; };
  p.api = { listKnowledge: async () => { apiCalls++; return []; } };
  await p.listKbEntries('kb1');
  assert.strictEqual(sessionCalls, 1);
  assert.strictEqual(apiCalls, 0);

  p.settings.imaSession = Object.assign({}, validSession(), { refreshExpireAt: NOW - 1 });
  p.settings.clientId = 'cid';
  p.settings.apiKey = 'key';
  await p.listKbEntries('kb1');
  assert.strictEqual(sessionCalls, 1);
  assert.strictEqual(apiCalls, 1);
});
