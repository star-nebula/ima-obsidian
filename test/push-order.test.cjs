'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const Module = require('node:module');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const notePush = require('../note-push.js');
const SAMPLES = require('./fixtures/4g-samples.json');

const KB = '7537096579374155';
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
  const now = Date.now();
  return {
    guid: 'g', userId: 'u', token: 't', refreshToken: 'r',
    tokenType: 1, idType: 2,
    tokenExpireAt: now + 2 * 3600 * 1000,
    refreshExpireAt: now + 30 * 24 * 3600 * 1000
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
  return {
    getFiles: () => [...map.values()],
    getMarkdownFiles: () => [...map.values()].filter((f) => /\.md$/i.test(f.name)),
    getAbstractFileByPath: (p) => map.get(p) || null,
    cachedRead: async (f) => f.content,
    readBinary: async (f) => Buffer.from(f.content || ''),
    adapter: {
      exists: async (p) => map.has(p),
      read: async (p) => (map.get(p) || {}).content || '',
      write: async (p, text) => { map.set(p, makeFile(p, text)); },
      getBasePath: () => ROOT
    },
    map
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

function pushRule(dir, kbId, kbName) {
  return {
    dirs: [dir], dir: dir, kbId: kbId, kbName: kbName,
    kbIds: [kbId], kbNames: [kbName],
    direction: 'push', time: '', timerDone: ''
  };
}

function makeGuard(remoteContent) {
  const fallback = notePush.canonicalDocHash('[]');
  const queries = [];
  return {
    queries: queries,
    get: async (docId) => {
      queries.push(docId);
      const content = remoteContent && Object.prototype.hasOwnProperty.call(remoteContent, docId)
        ? remoteContent[docId]
        : '[]';
      return { hash: notePush.canonicalDocHash(content) };
    },
    put: async () => {},
    drop: async () => {},
    nextConflictTitle: async (id) => '冲突-' + id
  };
}

function makeSessionMock() {
  const calls = [];
  const mock = {
    calls,
    cgi: async (action, body) => {
      calls.push({ action: action, body: body });
      if (action === 'add_doc') {
        const title = body.doc_info.basic_info.basic_info.title;
        const docid = 'note-' + title;
        return {
          code: 0,
          docid: docid,
          doc_ver: { doc_ver: 'v-' + docid },
          doc_info: { basic_info: { basic_info: { docid: docid, title: title, create_time: 1, modify_time: 2 } } }
        };
      }
      if (action === 'set_doc') return { code: 0, docid: body.docid, doc_ver: { doc_ver: 'v-' + body.docid } };
      if (action === 'get_doc') {
        return {
          code: 0,
          docid: body.docid,
          doc_ver: { doc_ver: 'v-' + body.docid },
          doc_info: {
            basic_info: { basic_info: { docid: body.docid, create_time: 1, modify_time: 2 } },
            content_info: { content_info: { content: '[]' } }
          }
        };
      }
      return { code: 0 };
    },
    path: async (p, body) => {
      calls.push({ action: p.split('/').pop(), body: body });
      return { code: 0 };
    }
  };
  return mock;
}

function wireSession(p, mock) {
  p.imaCgi = mock.cgi;
  p.imaCgiPath = mock.path;
  p.pushGuard = makeGuard;
  p.listSessionKbs = async () => [{ id: KB, name: 'test' }];
}

function clearNotices() { notices.length = 0; }

function nodesOf(body) {
  return JSON.parse(body.doc_info.content_info.content_info.content);
}

function walkNodes(nodes, fn) {
  for (const node of nodes || []) {
    if (!node || typeof node !== 'object') continue;
    fn(node);
    if (Array.isArray(node.children)) walkNodes(node.children, fn);
  }
}

function inlineLinks(body) {
  const out = [];
  walkNodes(nodesOf(body), (node) => {
    if (node.type === 'inline_link') out.push({ docId: node.docId, title: node.title });
  });
  return out;
}

function plainText(body) {
  const parts = [];
  walkNodes(nodesOf(body), (node) => {
    if (typeof node.text === 'string') parts.push(node.text);
  });
  return parts.join('');
}

function externalUrls(body) {
  const out = [];
  walkNodes(nodesOf(body), (node) => {
    if (node.type === 'a') out.push(node.url);
  });
  return out;
}

function addCalls(mock) {
  return mock.calls.filter((c) => c.action === 'add_doc');
}

function addByTitle(mock) {
  const out = new Map();
  for (const c of addCalls(mock)) out.set(c.body.doc_info.basic_info.basic_info.title, c);
  return out;
}

function hashBody(markdown) {
  const body = String(markdown).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  return crypto.createHash('sha256').update(body, 'utf8').digest('hex');
}

function sampleFiles() {
  return SAMPLES.map((s) => makeFile('samples/' + s.name, s.markdown));
}

function sampleItems() {
  return SAMPLES.map((s) => ({
    path: 'samples/' + s.name,
    basename: s.name.replace(/\.[a-z0-9]+$/i, ''),
    markdown: s.markdown
  }));
}

test('4J-1 排序: 4G 七篇样本中被引用方先推, 只认本轮批次内的目标', () => {
  const items = sampleItems();
  const ordered = notePush.orderPushFiles(items, {
    resolveFile: (t) => {
      const hit = notePush.findLinkFile(t, items);
      return hit ? { path: hit.path } : null;
    }
  });
  assert.strictEqual(ordered.length, 7);
  const pos = new Map(ordered.map((it, i) => [it.path, i]));
  const at = (part) => [...pos.entries()].find(([p]) => p.includes(part))[1];
  assert.ok(at('A-目标笔记') < at('B-引用A'), 'A 必须在 B 之前');
  assert.ok(at('A-目标笔记') < at('C-两条双链加外链'), 'A 必须在 C 之前');
  assert.ok(at('B-引用A') < at('C-两条双链加外链'), 'B 必须在 C 之前');
  assert.ok(at('D2-竖线别名') < at('C-两条双链加外链'), 'D2 必须在 C 之前');

  /* 批次外目标不产生依赖: 只推 B 时, A 不在批次里, 顺序保持原样 */
  const onlyB = notePush.orderPushFiles([items[1]], {
    resolveFile: () => ({ path: 'samples/A-目标笔记.md' })
  });
  assert.deepStrictEqual(onlyB.map((x) => x.path), [items[1].path]);

  /* 自引用不产生依赖, 顺序保持原样 */
  const self = notePush.orderPushFiles([items[6], items[0]], {
    resolveFile: (t) => {
      const hit = notePush.findLinkFile(t, items);
      return hit ? { path: hit.path } : null;
    }
  });
  assert.deepStrictEqual(self.map((x) => x.path), [items[6].path, items[0].path]);
});

test('4J-2 排序: 互相引用不死锁, 环内保持原相对顺序', () => {
  const items = [
    { path: 'samples/X-循环.md', markdown: '见 [[Y-循环]]' },
    { path: 'samples/Y-循环.md', markdown: '见 [[X-循环]]' }
  ];
  const ordered = notePush.orderPushFiles(items, {
    resolveFile: (t) => {
      const hit = notePush.findLinkFile(t, items);
      return hit ? { path: hit.path } : null;
    }
  });
  assert.deepStrictEqual(ordered.map((x) => x.path), [
    'samples/X-循环.md',
    'samples/Y-循环.md'
  ]);
});

test('4J-3 七篇样本整批假 call: A/B/C/D2 顺序正确, B/C 本轮就成 chip', async () => {
  const files = sampleFiles();
  const vault = makeVault(files);
  const p = makePlugin({
    settings: { dirMappings: [pushRule('samples', KB, 'test')] },
    vault: vault
  });
  const mock = makeSessionMock();
  wireSession(p, mock);
  clearNotices();

  await p.runPush(p.settings.dirMappings, 'b4j-samples', true, { full: true });

  const add = addByTitle(mock);
  const order = addCalls(mock).map((c) => c.body.doc_info.basic_info.basic_info.title);
  const at = (title) => order.indexOf(title);
  assert.ok(at('A-目标笔记') < at('B-引用A'), 'A 必须先于 B');
  assert.ok(at('A-目标笔记') < at('C-两条双链加外链'), 'A 必须先于 C');
  assert.ok(at('B-引用A') < at('C-两条双链加外链'), 'B 必须先于 C');
  assert.ok(at('D2-竖线别名') < at('C-两条双链加外链'), 'D2 必须先于 C');

  const bLinks = inlineLinks(add.get('B-引用A').body);
  assert.deepStrictEqual(bLinks, [{ docId: 'note-A-目标笔记', title: 'A-目标笔记' }]);

  const cLinks = inlineLinks(add.get('C-两条双链加外链').body);
  assert.deepStrictEqual(cLinks.map((x) => x.docId), [
    'note-A-目标笔记',
    'note-B-引用A',
    'note-D2-竖线别名'
  ]);
  assert.ok(cLinks.every((x) => x.docId.indexOf('D1') === -1), 'D1 不得被当成双链 chip');
  const urls = externalUrls(add.get('C-两条双链加外链').body).join(' ');
  assert.ok(urls.includes('https://obsidian.md'), '普通外链必须保留');
  assert.ok(urls.includes('D1-'), 'D1 必须走普通 Markdown 链接');

  const eText = plainText(add.get('E-指向不存在目标').body);
  assert.ok(eText.includes('[[E-这个目标不存在]]'), 'E 的双链必须保留原文');
  assert.deepStrictEqual(inlineLinks(add.get('E-指向不存在目标').body), []);
  const fText = plainText(add.get('F-自引用').body);
  assert.ok(fText.includes('[[F-自引用]]'), 'F 的自引用必须保留原文');
  assert.deepStrictEqual(inlineLinks(add.get('F-自引用').body), []);

  assert.strictEqual(p.settings.lastPushResult.created, 7);
  assert.strictEqual(p.settings.lastPushResult.failed, 0);
  assert.strictEqual(p.settings.lastPushResult.unresolved.length, 1);
  assert.deepStrictEqual(p.settings.lastPushResult.unresolved[0].targets, ['E-这个目标不存在']);

  const unresolvedNotices = notices.filter((n) => n.includes('下次同步会自动补'));
  assert.strictEqual(unresolvedNotices.length, 1, '整批只弹一条未解析提示');
  assert.ok(unresolvedNotices[0].includes('《E-指向不存在目标》有 1 条双链'));
  assert.ok(unresolvedNotices[0].includes('《E-这个目标不存在》'));
});

test('4J-4 unresolved 补引用: A 先推时 B 当轮成 chip; B 先推留下的欠账由普通 Sync 补上', async () => {
  const files = sampleFiles().filter((f) => /\/[AB]-/.test(f.path));
  const a1 = files.find((f) => f.name.indexOf('A-') === 0);
  const b1 = files.find((f) => f.name.indexOf('B-') === 0);
  const p1 = makePlugin({
    settings: { dirMappings: [pushRule('samples', KB, 'test')] },
    vault: makeVault(files)
  });
  const mock1 = makeSessionMock();
  wireSession(p1, mock1);

  /* 场景 1: A 先推, B 后推 -> 同轮直接拿到 A 的 docId, 不产生欠账 */
  await p1.pushFile(a1, false, true);
  await p1.pushFile(b1, false, true);
  assert.deepStrictEqual(inlineLinks(addByTitle(mock1).get('B-引用A').body),
    [{ docId: 'note-A-目标笔记', title: 'A-目标笔记' }]);
  assert.strictEqual(p1.settings.fileStates[b1.path].unresolved, undefined);

  /* 场景 2: B 先推(A 还没有编号) -> 只能保留原文; 再推 A; 普通 Sync 必须重推 B 补链 */
  clearNotices();
  const a2 = makeFile('samples/A-目标笔记.md', a1.content);
  const b2 = makeFile('samples/B-引用A.md', b1.content);
  const p2 = makePlugin({
    settings: { dirMappings: [pushRule('samples', KB, 'test')] },
    vault: makeVault([a2, b2])
  });
  const mock2 = makeSessionMock();
  wireSession(p2, mock2);

  const rB = await p2.pushFile(b2, false, true);
  assert.strictEqual(rB.result, 'created');
  assert.deepStrictEqual(p2.settings.fileStates[b2.path].unresolved, ['A-目标笔记']);
  assert.deepStrictEqual(inlineLinks(addByTitle(mock2).get('B-引用A').body), [],
    '第一次推 B 时 A 还没有编号, 只能保留原文');
  await p2.pushFile(a2, false, true);

  mock2.calls.length = 0;
  await p2.runPush(p2.settings.dirMappings, 'b4j-retry', true, { full: false });

  const setB = mock2.calls.find((c) => c.action === 'set_doc' && c.body.docid === 'note-B-引用A');
  assert.ok(setB, 'B 必须因 unresolved 被重推(set_doc)');
  assert.deepStrictEqual(inlineLinks(setB.body), [{ docId: 'note-A-目标笔记', title: 'A-目标笔记' }]);
  assert.strictEqual(p2.settings.fileStates[b2.path].unresolved, undefined, '补链成功后清掉 unresolved');
  assert.strictEqual(p2.settings.runHistory[0].success, 1, 'B 计入 success');
  assert.strictEqual(p2.settings.runHistory[0].skipped, 1, 'A 才是 skipped');
  assert.deepStrictEqual(p2.settings.runHistory[0].unresolved, []);
  assert.strictEqual(notices.filter((n) => n.includes('下次同步会自动补')).length, 0);
});

test('4J-5 互相引用: 两篇都成功, 第二篇本轮引用第一篇; 下轮第一篇补链', async () => {
  const x = makeFile('samples/X-循环.md', '见 [[Y-循环]]');
  const y = makeFile('samples/Y-循环.md', '见 [[X-循环]]');
  const p = makePlugin({
    settings: { dirMappings: [pushRule('samples', KB, 'test')] },
    vault: makeVault([x, y])
  });
  const mock = makeSessionMock();
  wireSession(p, mock);
  clearNotices();

  await p.runPush(p.settings.dirMappings, 'b4j-cycle-1', true, { full: true });
  const order = addCalls(mock).map((c) => c.body.doc_info.basic_info.basic_info.title);
  assert.deepStrictEqual(order, ['X-循环', 'Y-循环'], '环内按原顺序, 不死锁');
  const xAdd = addByTitle(mock).get('X-循环');
  const yAdd = addByTitle(mock).get('Y-循环');
  assert.deepStrictEqual(inlineLinks(xAdd.body), [], '先推的一篇只能保留原文');
  assert.deepStrictEqual(inlineLinks(yAdd.body), [{ docId: 'note-X-循环', title: 'X-循环' }]);
  assert.strictEqual(p.settings.lastPushResult.created, 2);
  assert.deepStrictEqual(p.settings.fileStates[x.path].unresolved, ['Y-循环']);

  mock.calls.length = 0;
  clearNotices();
  await p.runPush(p.settings.dirMappings, 'b4j-cycle-2', true, { full: false });
  const setX = mock.calls.find((c) => c.action === 'set_doc' && c.body.docid === 'note-X-循环');
  assert.ok(setX, '第二轮必须重推 X');
  assert.deepStrictEqual(inlineLinks(setX.body), [{ docId: 'note-Y-循环', title: 'Y-循环' }]);
  assert.strictEqual(p.settings.runHistory[0].success, 1);
  assert.strictEqual(p.settings.runHistory[0].skipped, 1);
});

test('4J-6 未解析长期存在: E 每轮重推且每轮只报一条, 不会刷屏', async () => {
  const e = makeFile('samples/E-指向不存在目标.md', SAMPLES.find((s) => s.name.indexOf('E-') === 0).markdown);
  const p = makePlugin({
    settings: { dirMappings: [pushRule('samples', KB, 'test')] },
    vault: makeVault([e])
  });
  const mock = makeSessionMock();
  wireSession(p, mock);
  clearNotices();

  await p.runPush(p.settings.dirMappings, 'b4j-e-1', true, { full: true });
  assert.strictEqual(p.settings.lastPushResult.created, 1);
  assert.deepStrictEqual(p.settings.fileStates[e.path].unresolved, ['E-这个目标不存在']);

  await p.runPush(p.settings.dirMappings, 'b4j-e-2', true, { full: true });
  assert.strictEqual(p.settings.lastPushResult.created, 1, '第二轮 hash 没变也必须重推');
  assert.strictEqual(p.settings.lastPushResult.skipped, 0);
  assert.deepStrictEqual(p.settings.fileStates[e.path].unresolved, ['E-这个目标不存在']);

  const unresolvedNotices = notices.filter((n) => n.includes('下次同步会自动补'));
  assert.strictEqual(unresolvedNotices.length, 2, '两轮各一条, 不按目标/文件刷屏');
  assert.ok(unresolvedNotices.every((n) => n.includes('《E-这个目标不存在》')));
});

test('4J-7 排序不改 4B hash 比较: 无变化全 skipped, 只重推改动的那篇', async () => {
  const files = sampleFiles().filter((f) => /\/[AB]-/.test(f.path));
  const vault = makeVault(files);
  const a = files.find((f) => f.name.indexOf('A-') === 0);
  const b = files.find((f) => f.name.indexOf('B-') === 0);
  const baseState = (file, noteId) => ({
    pushHash: hashBody(file.content),
    kbId: KB,
    uploadedName: file.name,
    mediaId: '',
    noteId: noteId,
    kbAttached: true,
    syncedAt: 1
  });
  const p = makePlugin({
    settings: {
      dirMappings: [pushRule('samples', KB, 'test')],
      fileStates: {
        [a.path]: baseState(a, 'note-A-目标笔记'),
        [b.path]: baseState(b, 'note-B-引用A')
      }
    },
    vault: vault
  });
  const mock = makeSessionMock();
  wireSession(p, mock);
  clearNotices();

  await p.runPush(p.settings.dirMappings, 'b4j-4b-1', true, { full: true });
  assert.strictEqual(p.settings.lastPushResult.created, 0);
  assert.strictEqual(p.settings.lastPushResult.skipped, 2, '排序不会制造额外重推');

  b.content = b.content.trimEnd() + '\n\n再引用一次 [[A-目标笔记]]。\n';
  b.stat.size = Buffer.byteLength(b.content);
  vault.map.set(b.path, b);
  mock.calls.length = 0;
  await p.runPush(p.settings.dirMappings, 'b4j-4b-2', true, { full: true });

  assert.strictEqual(p.settings.lastPushResult.created, 1, '只有 B 正文变了');
  assert.strictEqual(p.settings.lastPushResult.skipped, 1, 'A 的 hash 比较不受排序影响');
  const setB = mock.calls.find((c) => c.action === 'set_doc' && c.body.docid === 'note-B-引用A');
  assert.ok(setB);
  assert.deepStrictEqual(
    inlineLinks(setB.body).map((x) => x.docId),
    ['note-A-目标笔记', 'note-A-目标笔记']
  );
});

test('4J-8 旧 OpenAPI 记录无 noteId: 会话路由不 skip, 同轮补编号后 B 成 chip', async () => {
  const files = sampleFiles().filter((f) => /\/[AB]-/.test(f.path));
  const a = files.find((f) => f.name.indexOf('A-') === 0);
  const b = files.find((f) => f.name.indexOf('B-') === 0);
  const p = makePlugin({
    settings: {
      dirMappings: [pushRule('samples', KB, 'test')],
      fileStates: {
        [a.path]: {
          pushHash: hashBody(a.content),
          kbId: KB,
          uploadedName: a.name,
          mediaId: 'old-import-media',
          kbAttached: true,
          syncedAt: 1
        }
      }
    },
    vault: makeVault([b, a])
  });
  const mock = makeSessionMock();
  wireSession(p, mock);
  clearNotices();

  await p.runPush(p.settings.dirMappings, 'b4j-old-openapi', true, { full: true });

  const add = addByTitle(mock);
  assert.ok(add.has('A-目标笔记'), 'A 有旧 hash 但没有 noteId, 必须 add_doc');
  assert.ok(add.has('B-引用A'), 'B 仍需正常新建');
  const order = addCalls(mock).map((c) => c.body.doc_info.basic_info.basic_info.title);
  assert.ok(order.indexOf('A-目标笔记') < order.indexOf('B-引用A'), 'A 必须先于 B');
  assert.strictEqual(p.settings.lastPushResult.created, 2, 'A 不能因为 hash 相同被 skipped');
  assert.strictEqual(p.settings.lastPushResult.skipped, 0);
  assert.strictEqual(mock.calls.filter((c) => c.action === 'set_doc').length, 0,
    '没有 noteId 不能走 set_doc');
  assert.ok(p.settings.fileStates[a.path].noteId, 'A 必须拿到会话 noteId');
  assert.strictEqual(p.settings.fileStates[b.path].unresolved, undefined, 'B 不应留下 unresolved');
  assert.deepStrictEqual(
    inlineLinks(add.get('B-引用A').body),
    [{ docId: 'note-A-目标笔记', title: 'A-目标笔记' }],
    '同轮 A 拿到编号后, B 必须成 chip'
  );
});

test('4J-9 4B 守卫: 排序重排后只重推真正变化的 B, 不误判冲突', async () => {
  const files = sampleFiles().filter((f) => /\/[AB]-/.test(f.path));
  const a = files.find((f) => f.name.indexOf('A-') === 0);
  const b = files.find((f) => f.name.indexOf('B-') === 0);
  const state = (file) => ({
    pushHash: hashBody(file.content),
    kbId: KB,
    uploadedName: file.name,
    mediaId: '',
    noteId: 'note-' + file.basename,
    kbAttached: true,
    syncedAt: 1
  });
  const p = makePlugin({
    settings: {
      dirMappings: [pushRule('samples', KB, 'test')],
      fileStates: {
        [a.path]: state(a),
        [b.path]: state(b)
      }
    },
    vault: makeVault([b, a])
  });
  const mock = makeSessionMock();
  wireSession(p, mock);
  const guard = makeGuard({
    'note-A-目标笔记': '[]',
    'note-B-引用A': '[]'
  });
  p.pushGuard = () => guard;
  clearNotices();

  const ordered = await p.orderPushBatch([b, a]);
  assert.deepStrictEqual(ordered.map((f) => f.name), ['A-目标笔记.md', 'B-引用A.md'],
    '输入逆序, 排序后 A 先于 B');

  b.content = b.content.trimEnd() + '\n\n再引用一次 [[A-目标笔记]]。\n';
  b.stat.size = Buffer.byteLength(b.content);
  p.app.vault.map.set(b.path, b);
  mock.calls.length = 0;

  await p.runPush(p.settings.dirMappings, 'b4j-4b-guard', true, { full: true });

  assert.strictEqual(p.settings.lastPushResult.created, 1);
  assert.strictEqual(p.settings.lastPushResult.skipped, 1);
  assert.strictEqual(p.settings.lastPushResult.conflict, 0,
    'guard 记录与远端一致, 不应因为排序误判 conflict');
  const sets = mock.calls.filter((c) => c.action === 'set_doc');
  assert.deepStrictEqual(sets.map((c) => c.body.docid), ['note-B-引用A']);
  assert.deepStrictEqual(
    inlineLinks(sets[0].body).map((x) => x.docId),
    ['note-A-目标笔记', 'note-A-目标笔记']
  );
  assert.ok(guard.queries.includes('note-B-引用A'), 'B 必须查 guard 记录');
  assert.ok(!guard.queries.includes('note-A-目标笔记'), 'A 被 skip, 不应查 guard');
});
