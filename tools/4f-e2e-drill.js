'use strict';

/*
  4F 端到端演练：无 Client ID / API Key，只用本机已扫码会话，依次走
  Push current note -> Force re-push all -> Pull from IMA -> Sync 四个入口。

  只在内存里模拟 Obsidian vault，不写用户真实 vault；
  真实副作用只有 IMA 侧新建的「4F测试-」笔记（note_id 会写进证据，供用户删除）。
  证据不含 token / cookie / 二维码。
*/

const fs = require('fs');
const path = require('path');
const Module = require('node:module');
const login = require('./ima-login.js');
const notePush = require('../note-push.js');
const noteIndexLib = require('../note-index.js');

const ROOT = path.resolve(__dirname, '..');
const EVIDENCE = path.join(ROOT, 'docs', 'evidence', '4F-e2e.json');
const PREFIX = '4F测试-';
const PUSH_DIR = '4F测试推送';
const PULL_DIR = '4F测试拉取';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const notices = [];
const panelLogs = [];

function requestUrl(opts) {
  const o = opts || {};
  return fetch(o.url, {
    method: o.method || 'GET',
    headers: o.headers || {},
    body: o.body
  }).then(async (r) => {
    const buf = Buffer.from(await r.arrayBuffer());
    return { status: r.status, text: buf.toString('utf8'), arrayBuffer: buf };
  }).catch((e) => ({
    status: 0,
    text: JSON.stringify({ code: -1, msg: String((e && e.message) || e) }),
    arrayBuffer: Buffer.alloc(0)
  }));
}

const fakeObsidian = {
  Plugin: class {},
  PluginSettingTab: class {},
  Setting: class {},
  Notice: class { constructor(msg) { notices.push(String(msg)); } },
  Modal: class {},
  requestUrl: requestUrl
};

function loadPlugin() {
  const original = Module._load;
  Module._load = function (request) {
    if (request === 'obsidian') return fakeObsidian;
    return original.apply(this, arguments);
  };
  try {
    delete require.cache[require.resolve(path.join(ROOT, 'main.js'))];
    return require(path.join(ROOT, 'main.js'));
  } finally {
    Module._load = original;
  }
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
    map: map,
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

function makeGuard() {
  const recs = new Map();
  return {
    /* composeIndex 是同步接口，这里必须同步返回；notePush 里的 await 也兼容同步值 */
    get: (id) => recs.get(id) || null,
    put: async (id, rec) => { recs.set(id, rec); },
    drop: async (id) => { recs.delete(id); },
    nextConflictTitle: async (id, title) => title + '-冲突'
  };
}

function makePlugin(vault) {
  const P = loadPlugin();
  const p = new P();
  p.manifest = { version: '0.7.0' };
  p.settings = {
    clientId: '',
    apiKey: '',
    imaSession: login.readSession(),
    whitelist: '',
    dirMappings: [],
    fileStates: {},
    runHistory: [],
    enablePush: true,
    enablePull: true,
    noteMissing: 'wikilink'
  };
  p.app = { vault: vault, workspace: { getActiveFile: () => state.active } };
  p.panel = {
    start: (total, label) => panelLogs.push({ type: 'start', total: total, label: label }),
    update: () => {},
    finish: (text, isError) => panelLogs.push({ type: 'finish', text: String(text), error: !!isError }),
    idle: () => {}
  };
  p.running = false;
  p.saveSettings = async () => {};
  p.saveData = async () => {};
  p.pushGuard = () => guard;
  p.api = {
    post: async () => { throw new Error('OpenAPI 不应在会话模式被调用'); },
    checkRepeatedNames: async () => { throw new Error('OpenAPI 不应在会话模式被调用'); },
    listKnowledge: async () => { throw new Error('OpenAPI 不应在会话模式被调用'); },
    getDocContent: async () => { throw new Error('OpenAPI 不应在会话模式被调用'); }
  };
  return p;
}

const state = { active: null };
const guard = makeGuard();

function md(title, body) {
  return makeFile(PUSH_DIR + '/' + title + '.md', '# ' + title + '\n\n' + body + '\n');
}

function rulePush() {
  return { dirs: [PUSH_DIR], dir: PUSH_DIR, kbId: kbId, kbName: kbName, direction: 'push', time: '', timerDone: '' };
}

function rulePull() {
  return {
    dirs: [PULL_DIR], dir: PULL_DIR, kbId: kbId, kbName: kbName,
    kbIds: [kbId], kbNames: [kbName], direction: 'pull', time: '', timerDone: ''
  };
}

let kbId = '';
let kbName = '';

async function main() {
  const target = md(PREFIX + '目标笔记', '这是 4F 端到端测试的目标笔记。');
  const ref = md(PREFIX + '引用笔记', '引用目标：[[4F测试-目标笔记]]');
  const plain = md(PREFIX + '普通笔记', '这篇没有双链，用来验证无凭据时普通笔记也能走会话 add_doc。');
  const vault = makeVault([target, ref, plain]);
  const p = makePlugin(vault);
  const out = {
    at: new Date().toISOString(),
    env: '无 Client ID / API Key；仅本机扫码会话；内存 vault',
    entries: {},
    notes: []
  };

  if (!p.settings.imaSession) throw new Error('本机没有可用扫码会话');
  const kbs = await p.listSessionKbs();
  if (!kbs.length) throw new Error('会话下没有可写知识库');
  kbId = kbs[0].id;
  kbName = kbs[0].name;

  /* 重复演练时接管上次已存在的同名 4F 测试笔记，避免再新建一份；
     先读回远端正文写入冲突防护记录，后续 set_doc 不会被判成冲突。 */
  const existing = await p.listSessionKnowledge(kbId);
  for (const f of [target, ref, plain]) {
    const hit = existing.find((x) => x.mediaType === 11 && x.title === f.basename);
    if (!hit) continue;
    const docId = noteIndexLib.noteIdFromMediaId(hit.mediaId);
    if (!docId) continue;
    const res = await p.imaCgi('get_doc', { docid: docId, op: notePush.OP_ALL });
    const wrap = res && res.code === 0 && res.doc_info && res.doc_info.content_info && res.doc_info.content_info.content_info;
    if (!wrap) continue;
    await guard.put(docId, {
      hash: notePush.canonicalDocHash(wrap.content || ''),
      modifyTime: Date.now(),
      path: f.path
    });
    p.settings.fileStates[f.path] = {
      noteId: docId,
      kbId: kbId,
      uploadedName: f.basename + '.md',
      mediaId: '',
      syncedAt: Date.now()
    };
    await sleep(400);
  }

  for (const f of [target, ref, plain]) {
    state.active = f;
    const before = notices.length;
    await p.pushCurrent();
    const st = p.settings.fileStates[f.path] || {};
    out.entries['pushCurrent:' + f.basename] = {
      ok: !!st.noteId,
      noteId: st.noteId || '',
      result: panelLogs.filter((x) => x.type === 'finish').slice(-1)[0] || null,
      notices: notices.slice(before)
    };
    if (st.noteId) out.notes.push({ file: f.basename + '.md', noteId: st.noteId });
    await sleep(600);
  }

  p.settings.dirMappings = [rulePush(), rulePull()];
  p._pushTargets = null;

  const n0 = notices.length;
  await p.pushAll(true, 'drill-force');
  await sleep(800);
  out.entries.forceRepushAll = {
    ok: !!(p.settings.lastPushResult && p.settings.lastPushResult.failed === 0),
    result: p.settings.lastPushResult || null,
    notices: notices.slice(n0)
  };

  const n1 = notices.length;
  await p.pullAll('drill-pull');
  await sleep(800);
  const pulledRef = vault.getAbstractFileByPath(PULL_DIR + '/' + PREFIX + '引用笔记.md');
  out.entries.pullAll = {
    ok: !!pulledRef && /\[\[4F测试-目标笔记\]\]/.test(pulledRef.content),
    result: panelLogs.filter((x) => x.type === 'finish').slice(-1)[0] || null,
    notices: notices.slice(n1),
    pulledReference: pulledRef ? pulledRef.content : ''
  };

  const n2 = notices.length;
  await p.syncAll();
  out.entries.syncAll = {
    ok: !p.running,
    result: panelLogs.filter((x) => x.type === 'finish').slice(-1)[0] || null,
    notices: notices.slice(n2)
  };

  const refId = (p.settings.fileStates[ref.path] || {}).noteId;
  if (refId) {
    const res = await p.imaCgi('get_doc', { docid: String(refId), op: notePush.OP_ALL });
    let nodes = [];
    try {
      const wrap = res.doc_info && res.doc_info.content_info && res.doc_info.content_info.content_info;
      nodes = JSON.parse((wrap && wrap.content) || '[]');
    } catch (e) { nodes = []; }
    const link = (function walk(list) {
      for (const x of list || []) {
        if (x && (x.type === 'inline_link' || x.type === 'link_card') && x.docId) return x;
        if (x && Array.isArray(x.children)) {
          const hit = walk(x.children);
          if (hit) return hit;
        }
      }
      return null;
    })(nodes);
    out.readBack = link ? { inlineLinkDocId: link.docId, title: link.title || '', mediaType: link.mediaType } : null;
  }

  fs.mkdirSync(path.dirname(EVIDENCE), { recursive: true });
  fs.writeFileSync(EVIDENCE, JSON.stringify(out, null, 2), 'utf8');
  console.log(JSON.stringify({
    evidence: path.relative(ROOT, EVIDENCE),
    notes: out.notes,
    entries: Object.keys(out.entries).map((k) => ({ name: k, ok: out.entries[k].ok })),
    pullHasWikilink: !!(out.entries.pullAll && out.entries.pullAll.ok)
  }, null, 2));
}

main().catch((e) => {
  console.error(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
  process.exit(1);
});
