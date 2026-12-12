'use strict';

/*
  推送侧：markdown -> fmt2 节点树，以及 add_doc / set_doc 请求体构造。
  纯函数模块，不碰 vault、不发请求，供插件调用与单测直接 require。

  请求体结构对齐客户端扩展 4.64.3 的 convertSetDocRequest / convertAddDocRequest
  （来源：ima.copilot 本地扩展 assets/ima-background.ts.js）。
*/

const crypto = require('crypto');
const { toInlineLinkNode } = require('./note-link');

const MEDIA_TYPE_NOTE = 11;
/* 客户端把三种展示形态都当作双链：inline_link / link_card / a */
const LINK_NODE_KEYS = new Set(['inline_link', 'link_card', 'a']);

const OP_ALL = {
  op_basic: true,
  op_content: true,
  op_resource: true,
  op_attach: true,
  disable_cover: false,
  op_attach_detail: true
};

/* 与客户端 computeCitedDocIds 一致：按出现顺序去重，忽略非笔记链接 */
function computeCitedDocIds(nodes) {
  const out = [];
  const seen = new Set();
  const walk = (list) => {
    for (const node of list || []) {
      if (!node || typeof node !== 'object') continue;
      if (
        LINK_NODE_KEYS.has(node.type) &&
        node.mediaType === MEDIA_TYPE_NOTE &&
        typeof node.docId === 'string' &&
        node.docId
      ) {
        if (!seen.has(node.docId)) {
          seen.add(node.docId);
          out.push(node.docId);
        }
      }
      if (Array.isArray(node.children)) walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

function appendText(nodes, text, mark) {
  if (!text) return;
  const last = nodes[nodes.length - 1];
  if (
    last &&
    typeof last.text === 'string' &&
    !!last.bold === !!(mark && mark.bold) &&
    !!last.italic === !!(mark && mark.italic) &&
    !!last.code === !!(mark && mark.code)
  ) {
    last.text += text;
    return;
  }
  const node = { text: text };
  if (mark && mark.bold) node.bold = true;
  if (mark && mark.italic) node.italic = true;
  if (mark && mark.code) node.code = true;
  nodes.push(node);
}

/* 行内：[[双链]]、**粗体**、*斜体*、`代码`、[文字](url)
   opts.resolve(target) -> { docId, title } | null
   未解析的 [[X]] 原样保留为文本，和拉取侧“悬空链”口径一致 */
function parseInline(text, opts) {
  const o = opts || {};
  const out = [];
  const src = String(text == null ? '' : text);
  let i = 0;

  const pushText = (s, mark) => appendText(out, s, mark);

  while (i < src.length) {
    const rest = src.slice(i);

    let m = rest.match(/^\[\[([^\]\n]+?)\]\]/);
    if (m) {
      const inner = m[1];
      const bar = inner.indexOf('|');
      const target = (bar === -1 ? inner : inner.slice(0, bar)).trim();
      const alias = bar === -1 ? '' : inner.slice(bar + 1).trim();
      let hit = null;
      try {
        hit = o.resolve ? o.resolve(target) : null;
      } catch (e) {
        hit = null;
      }
      if (hit && hit.docId) {
        const node = toInlineLinkNode({
          docId: hit.docId,
          title: hit.title || alias || target,
          url: hit.url
        });
        out.push(node);
      } else {
        pushText(m[0], null);
      }
      i += m[0].length;
      continue;
    }

    m = rest.match(/^\*\*([\s\S]+?)\*\*/);
    if (m) {
      pushText(m[1], { bold: true });
      i += m[0].length;
      continue;
    }

    m = rest.match(/^\*([^*\n]+?)\*/);
    if (m) {
      pushText(m[1], { italic: true });
      i += m[0].length;
      continue;
    }

    m = rest.match(/^`([^`\n]+?)`/);
    if (m) {
      pushText(m[1], { code: true });
      i += m[0].length;
      continue;
    }

    m = rest.match(/^\[([^\]\n]+?)\]\(([^)\s]+)\)/);
    if (m) {
      out.push({ type: 'a', url: m[2], children: [{ text: m[1] }] });
      i += m[0].length;
      continue;
    }

    const next = rest.search(/[\[*`]/);
    const take = next === -1 ? rest.length : Math.max(1, next);
    pushText(rest.slice(0, take), null);
    i += take;
  }

  if (!out.length) out.push({ text: '' });
  return out;
}

function isOrderedMarker(marker) {
  return /^\d+[.)]$/.test(marker);
}

/* markdown -> fmt2 根节点数组
   opts.resolve 同 parseInline；opts.nextId 可注入固定 id 便于测试 */
function markdownToFmt2(markdown, opts) {
  const o = opts || {};
  const lines = String(markdown == null ? '' : markdown).replace(/\r\n/g, '\n').split('\n');
  const nodes = [];
  let auto = 0;
  const nextId = typeof o.nextId === 'function'
    ? o.nextId
    : () => 'n' + (++auto).toString(36) + Math.random().toString(36).slice(2, 6);

  let paragraph = [];
  let listCounter = 0;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    nodes.push({ id: nextId(), type: 'p', children: parseInline(paragraph.join('\n'), o) });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const fence = line.match(/^```([A-Za-z0-9_+-]*)\s*$/);
    if (fence) {
      flushParagraph();
      const body = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        body.push(lines[i]);
        i++;
      }
      nodes.push({
        id: nextId(),
        type: 'code_block',
        language: fence[1] || '',
        children: body.map((ln) => ({ id: nextId(), type: 'code_line', children: [{ text: ln }] }))
      });
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushParagraph();
      listCounter = 0;
      nodes.push({
        id: nextId(),
        type: 'h' + heading[1].length,
        children: parseInline(heading[2], o)
      });
      continue;
    }

    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flushParagraph();
      listCounter = 0;
      nodes.push({ id: nextId(), type: 'hr' });
      continue;
    }

    const item = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (item) {
      flushParagraph();
      const indent = 1 + Math.floor(item[1].replace(/\t/g, '  ').length / 2);
      const ordered = isOrderedMarker(item[2]);
      if (ordered) listCounter++;
      else listCounter = 0;
      const node = {
        id: nextId(),
        type: 'p',
        indent: indent,
        listStyleType: ordered ? 'decimal' : 'bulleted',
        children: parseInline(item[3], o)
      };
      if (ordered) node.listStart = listCounter;
      nodes.push(node);
      continue;
    }

    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      flushParagraph();
      const body = [quote[1]];
      while (i + 1 < lines.length && /^>\s?/.test(lines[i + 1])) {
        i++;
        body.push(lines[i].replace(/^>\s?/, ''));
      }
      nodes.push({
        id: nextId(),
        type: 'blockquote',
        children: [{ id: nextId(), type: 'p', children: parseInline(body.join('\n'), o) }]
      });
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      listCounter = 0;
      continue;
    }

    paragraph.push(line);
  }
  flushParagraph();
  return nodes;
}

function contentJson(content) {
  return typeof content === 'string' ? content : JSON.stringify(content || []);
}

function basicInfo(doc) {
  const d = doc || {};
  return {
    category: '',
    content_size: Buffer.byteLength(contentJson(d.content)),
    cover_image: d.cover || '',
    cover_image_coskey: '',
    create_time: Number(d.createTime),
    docid: String(d.docId || ''),
    extend: {
      title_input: String((d.extend && d.extend.title_input) || 2),
      water_mark: (d.extend && d.extend.water_mark) || ''
    },
    modify_time: Number(d.modifyTime),
    resource_size: 0,
    status: 0,
    summary: d.summary || '',
    summary_style: d.summaryStyle || {},
    tags: [],
    title: d.title || ''
  };
}

function docInfo(doc, withFolder) {
  const d = doc || {};
  const basic = basicInfo(d);
  if (withFolder) {
    basic.folder_id = d.folderId || '';
    basic.folder_name = d.folderName || '';
  }
  const info = {
    basic_info: { basic_info: basic, version: d.backendVersion || '', lastsign_time: 0 },
    content_info: {
      content_info: { content: contentJson(d.content), doctype: 0, extend: {} },
      compress_type: 1
    },
    resource_info: { resource_info: { res_size: {} }, lastsign_time: 0 },
    /* 客户端这里必须是数组；传对象会被服务端判为 Unmarshal 失败 */
    attach_info: { attach_info: Array.isArray(d.attachInfo) ? d.attachInfo : [] },
    bilink_info: { cited_docids: computeCitedDocIds(d.content) }
  };
  if (d.attachDetail) info.attach_detail = d.attachDetail;
  return info;
}

function buildSetDocRequest(doc) {
  const d = doc || {};
  return {
    docid: String(d.docId || ''),
    req_id: String(d.modifyTime),
    doc_info: docInfo(d, false),
    is_guide_doc: false,
    doc_ver: { doc_ver: d.backendVersion || '' },
    op: OP_ALL,
    operate_history: 0,
    words_num: Number(d.wordsNum || 0)
  };
}

function buildAddDocRequest(doc) {
  const d = doc || {};
  const body = {
    doc_info: docInfo(d, true),
    is_guide_doc: false,
    words_num: Number(d.wordsNum || 0)
  };
  /* 客户端 convertAddDocRequest: 外层带知识库归属, 缺省则不落知识库(个人笔记) */
  if (d.kbId) body.knowledge_base_id = String(d.kbId);
  if (d.folderId) body.knowledge_folder_id = String(d.folderId);
  return body;
}

/* ---------- 推送侧: [[双链]] -> inline_link 的真实写入 ---------- */

/* 代码块/行内代码里的 [[...]] 是示例文本, 不是双链:
   扫描前把代码区域替换成空格(保留换行), 避免把 `[[...]]` 记成未解析目标而每轮重推 */
function maskCode(markdown) {
  const src = String(markdown == null ? '' : markdown);
  const chars = src.split('');
  const mask = (from, to) => {
    for (let k = from; k < to; k++) if (chars[k] !== '\n') chars[k] = ' ';
  };
  let i = 0;
  while (i < src.length) {
    if (src.startsWith('```', i)) {
      const end = src.indexOf('```', i + 3);
      if (end === -1) { mask(i, src.length); break; }
      mask(i, end + 3);
      i = end + 3;
      continue;
    }
    if (src[i] === '`') {
      let run = 1;
      while (src[i + run] === '`') run++;
      const fence = '`'.repeat(run);
      const end = src.indexOf(fence, i + run);
      if (end === -1) { i += run; continue; }
      mask(i, end + run);
      i = end + run;
      continue;
    }
    i++;
  }
  return chars.join('');
}

/* 正文里有没有 Obsidian 双链; 有才走内部笔记接口, 没有保持 import_doc 老路径 */
function hasWikilinks(markdown) {
  return /\[\[[^\]\n]+?\]\]/.test(maskCode(markdown));
}

/* 按 Obsidian 链接口径找目标文件: 先精确路径(带不带 .md), 再唯一同名 basename。
   重名 basename 无法确定指向, 返回 null(由调用方降级为纯文本), 不猜。 */
function findLinkFile(target, files) {
  const t = String(target == null ? '' : target).trim();
  if (!t) return null;
  const list = files || [];
  for (const f of list) {
    if (f.path === t || f.path === t + '.md') return f;
  }
  const lower = t.toLowerCase();
  const same = list.filter((f) => String(f.basename || '').toLowerCase() === lower);
  return same.length === 1 ? same[0] : null;
}

/* 提取双链目标(去别名/标题/块引用), 保序去重; 用于上报未解析清单 */
function wikilinkTargets(markdown) {
  const src = maskCode(markdown);
  const out = [];
  const seen = new Set();
  const re = /\[\[([^\]\n]+?)\]\]/g;
  let m;
  while ((m = re.exec(src))) {
    let inner = m[1];
    const bar = inner.indexOf('|');
    if (bar !== -1) inner = inner.slice(0, bar);
    inner = inner.split('#')[0].split('^')[0].trim();
    if (inner && !seen.has(inner)) {
      seen.add(inner);
      out.push(inner);
    }
  }
  return out;
}

/* ---------- 4J: 本轮批量推送按引用关系排序 ---------- */

/* 只在本轮待推送文件内排序: 被引用方先推, 同批后推的笔记才能拿到前面笔记的 docId.
   items: [{ path, markdown }], 非 md 文件 markdown 传空串.
   opts.resolveFile(target) -> { path } | null, 与推送侧同一套 Obsidian 链接解析口径.
   批次外的目标不产生依赖(不把全 vault 拉进来); 互相引用的环用强连通分量收敛,
   环内保持原相对顺序, 不死锁也不报错. 返回新数组, 不修改入参. */
function orderPushFiles(items, opts) {
  const list = Array.isArray(items) ? items.slice() : [];
  const n = list.length;
  if (n < 2) return list;
  const o = opts || {};
  const resolveFile = typeof o.resolveFile === 'function' ? o.resolveFile : null;
  const byPath = new Map();
  list.forEach((it, i) => {
    if (it && it.path) byPath.set(String(it.path), i);
  });

  /* deps[i] = 第 i 篇引用的批次内文件下标集合(依赖方 -> 被依赖方) */
  const deps = new Array(n);
  for (let i = 0; i < n; i++) deps[i] = new Set();
  for (let i = 0; i < n; i++) {
    const md = String((list[i] && list[i].markdown) == null ? '' : list[i].markdown);
    if (!md) continue;
    for (const target of wikilinkTargets(md)) {
      let hit = null;
      try {
        hit = resolveFile ? resolveFile(target) : null;
      } catch (e) {
        hit = null;
      }
      if (!hit || !hit.path) continue;
      const j = byPath.get(String(hit.path));
      if (j == null || j === i) continue;   /* 自引用不参与排序 */
      deps[i].add(j);
    }
  }

  /* Tarjan 求强连通分量: 环不拆开, 整块按原顺序输出 */
  const index = new Array(n).fill(-1);
  const low = new Array(n).fill(0);
  const onStack = new Array(n).fill(false);
  const stack = [];
  const sccOf = new Array(n).fill(-1);
  const sccs = [];
  let counter = 0;
  const strongConnect = (v) => {
    index[v] = counter;
    low[v] = counter;
    counter++;
    stack.push(v);
    onStack[v] = true;
    for (const w of deps[v]) {
      if (index[w] === -1) {
        strongConnect(w);
        low[v] = Math.min(low[v], low[w]);
      } else if (onStack[w]) {
        low[v] = Math.min(low[v], index[w]);
      }
    }
    if (low[v] === index[v]) {
      const members = [];
      let w;
      do {
        w = stack.pop();
        onStack[w] = false;
        sccOf[w] = sccs.length;
        members.push(w);
      } while (w !== v);
      members.sort((a, b) => a - b);
      sccs.push(members);
    }
  };
  for (let i = 0; i < n; i++) if (index[i] === -1) strongConnect(i);

  /* 凝聚图: 被依赖方 SCC -> 依赖方 SCC; 入度 0 的先出 */
  const out = sccs.map(() => new Set());
  const indeg = new Array(sccs.length).fill(0);
  for (let i = 0; i < n; i++) {
    for (const j of deps[i]) {
      const dependent = sccOf[i];
      const dependency = sccOf[j];
      if (dependent === dependency || out[dependency].has(dependent)) continue;
      out[dependency].add(dependent);
      indeg[dependent]++;
    }
  }
  const ready = [];
  for (let s = 0; s < sccs.length; s++) if (indeg[s] === 0) ready.push(s);
  const ordered = [];
  while (ready.length) {
    /* 同层按原文件序取最小, 保证每次结果稳定可复现 */
    let pick = 0;
    for (let k = 1; k < ready.length; k++) {
      if (sccs[ready[k]][0] < sccs[ready[pick]][0]) pick = k;
    }
    const s = ready.splice(pick, 1)[0];
    ordered.push(...sccs[s]);
    for (const d of out[s]) {
      indeg[d]--;
      if (indeg[d] === 0) ready.push(d);
    }
  }
  /* 凝聚图理论上无环; 防御性兜底保证不丢文件 */
  if (ordered.length !== n) {
    const seen = new Set(ordered);
    for (let i = 0; i < n; i++) if (!seen.has(i)) ordered.push(i);
  }
  return ordered.map((i) => list[i]);
}

/* 字数按客户端口径近似: CJK 逐字 + 拉丁词/数字 */
function countWords(markdown) {
  const text = String(markdown == null ? '' : markdown);
  const cjk = (text.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  const rest = text.replace(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ');
  const latin = (rest.match(/[A-Za-z0-9_]+/g) || []).length;
  return cjk + latin;
}

function cgiError(action, res) {
  const code = res && res.code;
  const msg = res && (res.msg || res.message);
  const err = new Error(action + ' code=' + (code == null ? '?' : code) + (msg ? ' ' + msg : ''));
  err.code = code;
  return err;
}

/* ---------- 冲突防护: 正文指纹 ----------
   同一篇笔记在 ima 侧被改过时, 再推送会整篇覆盖 —— 所以每次写完都读回一次,
   把读回的 fmt2 做规范化 JSON 后算 sha256 当"上次推送正文"的指纹。
   键序不影响结果(递归排序), 数组顺序保持原样(节点顺序本身就是内容)。
   节点 id 每次渲染都会重新生成(markdownToFmt2 也是随机 id), 它不承载正文语义;
   若把它算进指纹, 同一篇笔记每次同步都会被误判成"远端已改"(4L)。 */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}

/* 只剥离已知的易变字段: 目前实测每次渲染都变的只有节点 id。
   其它字段(链接 docId、title、样式)都参与语义, 不能误伤。 */
function stripVolatileFields(value) {
  if (Array.isArray(value)) return value.map(stripVolatileFields);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      if (key === 'id') continue;
      out[key] = stripVolatileFields(value[key]);
    }
    return out;
  }
  return value;
}

const DOC_HASH_VERSION = 2;

function canonicalDocHash(content) {
  let obj = content;
  if (typeof content === 'string') {
    try { obj = JSON.parse(content); } catch (e) { obj = content; }
  }
  return crypto.createHash('sha256')
    .update(stableStringify(stripVolatileFields(obj == null ? '' : obj)))
    .digest('hex');
}

const CONFLICT_REASON_TEXT = {
  remote_changed: '远端被改',
  no_record: '本地无推送记录',
  fetch_failed: '拉取原文失败',
  kb_removed: '远端已从知识库移除，已重新入库',
  already_in_kb: '已在库，已更新正文',
  empty_remote: '远端正文为空，已重写',
  deleted_remote: '远端已删除，已跳过重建'
};

function conflictReasonText(reason) {
  return CONFLICT_REASON_TEXT[reason] || ('未知原因（' + String(reason || '?') + '）');
}

function docResult(action, res, fallbackId) {
  if (!res || res.code !== 0) throw cgiError(action, res);
  const info = res.doc_info && res.doc_info.basic_info && res.doc_info.basic_info.basic_info;
  return {
    noteId: String(res.docid || (info && info.docid) || fallbackId || ''),
    backendVersion: String((res.doc_ver && res.doc_ver.doc_ver)
      || (res.doc_info && res.doc_info.basic_info && res.doc_info.basic_info.version) || '')
  };
}

/* call(action, body) 由调用方注入(tools/ima-login.js 的 call), 便于单测假打 */
async function fetchDoc(call, docId) {
  const res = await call('get_doc', { docid: String(docId), op: OP_ALL });
  if (!res || res.code !== 0) throw cgiError('get_doc', res);
  const wrap = res.doc_info && res.doc_info.basic_info;
  const info = (wrap && wrap.basic_info) || {};
  const contentWrap = res.doc_info && res.doc_info.content_info && res.doc_info.content_info.content_info;
  const content = (contentWrap && contentWrap.content) || '';
  let contentEmpty = true;
  if (typeof content === 'string') {
    const trimmed = content.trim();
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed);
        contentEmpty = Array.isArray(parsed) ? parsed.length === 0 : false;
      } catch (e) {
        contentEmpty = trimmed === '';
      }
    }
  } else if (Array.isArray(content)) {
    contentEmpty = content.length === 0;
  } else if (content != null) {
    contentEmpty = false;
  }
  return {
    docId: String(info.docid || docId),
    backendVersion: String((res.doc_ver && res.doc_ver.doc_ver) || (wrap && wrap.version) || ''),
    createTime: Number(info.create_time) || 0,
    modifyTime: Number(info.modify_time) || 0,
    title: info.title || '',
    summary: info.summary || '',
    /* 只有响应里真的带 folder_id 才当"已知"; 老假数据/老接口没有该字段时为 null,
       不能误当成"移出知识库"(空字符串) */
    folderId: info.folder_id == null ? null : String(info.folder_id),
    folderName: String(info.folder_name == null ? '' : info.folder_name),
    status: info.status == null ? '' : info.status,
    isDeleted: info.is_deleted === true || info.deleted === true ||
      (typeof info.status === 'string' && /delete/i.test(info.status)),
    contentEmpty: contentEmpty,
    content: content
  };
}

async function createDoc(call, doc) {
  return docResult('add_doc', await call('add_doc', buildAddDocRequest(doc)), doc.docId);
}

async function updateDoc(call, doc) {
  return docResult('set_doc', await call('set_doc', buildSetDocRequest(doc)), doc.docId);
}

/*
  把一篇 markdown 推成 ima 笔记(正文里的 [[双链]] 落成 inline_link)。
  opts:
    call(action, body)  必填, 内部 CGI 调用器
    markdown            必填(已剥 frontmatter)
    title               笔记标题
    resolve(target)     -> {docId,title} | null, 同步函数
    existing            {docId} 存在则 set_doc, 否则 add_doc
    kbId / folderId     可选, add_doc 的知识库归属
    path                可选, 本地相对路径(记进冲突防护记录, 供拉取侧 docId -> 文件名反解)
    bodyUnchanged       可选, 本地正文 pushHash 与本次一致; 旧记录升级与
                        「本地没改、远端改了」的跳过判定都靠它
    guard               可选, 冲突防护记录(生产用 push-records.js 注入):
                          get(docId) -> {hash,v} | null
                          put(docId, {hash, at, modifyTime})
                          drop(docId)
                          recordConflict({docId, reason, at, path, title}) 可选
                          nextConflictTitle(sourceDocId, baseTitle) -> string
                        不传 = 不做冲突判断(旧行为, 只为兼容既有调用与单测)
  返回 { mode: 'add'|'set'|'conflict', noteId, ... }
    conflict 时原笔记不动, noteId 指向新存的【冲突笔记】, reason 说明原因
*/
function makeLocalId(now) {
  return 'local-' + (typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : now.toString(36) + Math.random().toString(36).slice(2, 8));
}

/* 写完立刻读回一次, 记下的既是"我推上去的内容", 也是下次比对的基准 */
async function readBackRecord(call, noteId, localContent) {
  const at = new Date().toISOString();
  try {
    const rb = await fetchDoc(call, noteId);
    return { hash: canonicalDocHash(rb.content), v: DOC_HASH_VERSION, modifyTime: rb.modifyTime, at: at, verified: true };
  } catch (e) {
    /* 读回失败不推翻已经成功的写入: 记本地指纹, 下次比对必然不一致 -> 走冲突分支(安全侧) */
    return { hash: canonicalDocHash(localContent), v: DOC_HASH_VERSION, modifyTime: 0, at: at, verified: false };
  }
}

async function pushNote(opts) {
  const o = opts || {};
  if (typeof o.call !== 'function') throw new Error('pushNote 需要 call(action, body)');
  const markdown = String(o.markdown == null ? '' : o.markdown);
  const resolve = typeof o.resolve === 'function' ? o.resolve : null;
  if (!String(markdown).trim()) throw new Error('pushNote: 正文为空');

  const content = markdownToFmt2(markdown, { resolve: resolve || undefined });
  const citedDocIds = computeCitedDocIds(content);
  const unresolved = wikilinkTargets(markdown).filter((t) => {
    if (!resolve) return true;
    try { return !resolve(t); } catch (e) { return true; }
  });
  const now = Date.now();
  const guard = o.guard || null;
  /* 上轮遗留的未解析双链欠账: 即使本轮都已解析, 也必须重推一次把 chip 写进远端 */
  const unresolvedDebt = !!o.unresolvedDebt;
  const base = {
    title: String(o.title || ''),
    content: content,
    wordsNum: countWords(markdown),
    kbId: o.kbId,
    folderId: o.folderId,
    folderName: o.folderName
  };
  /* 记录写失败不拦推送(正文已经上去了), 但要把错误带回调用方留痕 */
  const rememberRecord = async (noteId, rec) => {
    if (!guard || typeof guard.put !== 'function') return '';
    const payload = Object.assign({}, rec, { path: String(o.path || '') });
    try { await guard.put(noteId, payload); return ''; } catch (e) { return String((e && e.message) || e); }
  };

  let remoteDeleted = false;
  if (o.existing && o.existing.docId) {
    const existingId = String(o.existing.docId);
    /* set_doc 整篇覆盖: 先读最新版拿 doc_ver 与创建时间, 正文按本地重写 */
    let remote = null;
    let fetchErr = null;
    try {
      remote = await fetchDoc(o.call, existingId);
    } catch (e) {
      /* 100006 = 远端已删除: 当作新笔记重建, 一次删除不该让推送永久卡死 */
      if (e.code !== 100006) {
        if (!guard) throw e;
        fetchErr = e;
      } else {
        remoteDeleted = true;
        try { if (guard && typeof guard.drop === 'function') await guard.drop(existingId); } catch (x) { /* 旧记录清不掉不影响重建 */ }
      }
    }

    /* 4L/4M: 笔记还在, 但要区分「被移出知识库」与「只是正文为空」。
       「在不在库」不再看 folder_id / knowledge_exist_info —— 实测前者对任何笔记恒为空、
       后者在内部接口响应里是 undefined(见 docs/evidence/4L-folder-id-reliability.md),
       改由调用方注入的 isInKb(noteId) 按 get_knowledge_list 成员列表判定(按库按批次缓存)。
       isInKb 明确返回 false 才视为已移出: 复用原 docId 重新挂库, 正文变了才 set_doc。
       attach 回 500100(已添加过该数据)等价于「已在库」, 必须继续走 set_doc, 不能在这里
       提前返回失败 —— 那正是「编辑已在库笔记写不进正文」的回归。 */
    let inKb = null;
    if (remote && typeof o.isInKb === 'function') {
      try { inKb = await o.isInKb(remote.docId); } catch (e) { inKb = null; }
    }
    const kbRemoved = !!remote && inKb === false;
    /* 4M: 「远端正文为空」只有在本地确实推过这一篇(有防冲突记录)时才当自愈重写。
       没有记录时, 空正文的远端可能是用户自建的空笔记, 不能直接覆盖 —— 交给下面的
       no_record 冲突分支另存, 保持 4B「无记录不覆盖」的安全语义(否则空正文会抢先
       命中本分支, 把「无记录→另存冲突副本」的核心语义吃掉)。 */
    let priorRec = null;
    let priorFetched = false;
    if (guard && remote && remote.contentEmpty) {
      try { priorRec = await guard.get(remote.docId); } catch (e) { priorRec = null; }
      priorFetched = true;
    }
    const emptyRemote = !!remote && remote.contentEmpty && !!priorRec;
    if (remote && (emptyRemote || kbRemoved)) {
      const reason = emptyRemote ? 'empty_remote' : 'kb_removed';
      let attachRes = { ok: true, code: 0, msg: '' };
      if (typeof o.attach === 'function') {
        try { attachRes = (await o.attach(remote.docId)) || { ok: true, code: 0, msg: '' }; }
        catch (e) { attachRes = { ok: false, code: 'EXCEPTION', msg: String((e && e.message) || e) }; }
      }
      /* add_knowledge 的 500100 = 「已添加过该数据」, 是幂等成功, 不是失败 */
      const alreadyInKb = !!(attachRes && (attachRes.code === 500100 || attachRes.alreadyInKb === true));
      const attachOk = !!(attachRes && (attachRes.ok !== false || alreadyInKb));
      if (!attachOk) {
        return {
          mode: 'attach_failed',
          reason: reason,
          reasonText: conflictReasonText(reason),
          noteId: remote.docId,
          attach: attachRes,
          content: content,
          citedDocIds: citedDocIds,
          unresolved: unresolved,
          record: null,
          recordError: ''
        };
      }
      /* 移出库却又收到「已在库」: 说明成员列表没覆盖到(例如笔记在子文件夹),
         真实结果是「已更新正文」, 不能报成重新入库或失败。 */
      const effectiveReason = (reason === 'kb_removed' && alreadyInKb) ? 'already_in_kb' : reason;
      let rec = priorRec;
      if (!priorFetched && guard) { try { rec = await guard.get(remote.docId); } catch (e) { rec = null; } }
      const remoteHash = canonicalDocHash(remote.content);
      const needSet = remote.contentEmpty || !o.bodyUnchanged;
      let outRec = rec;
      let recordError = '';
      if (needSet) {
        const saved = await updateDoc(o.call, Object.assign({}, base, {
          docId: remote.docId,
          createTime: remote.createTime || now,
          modifyTime: now,
          backendVersion: remote.backendVersion,
          summary: remote.summary
        }));
        outRec = await readBackRecord(o.call, saved.noteId, content);
        recordError = await rememberRecord(saved.noteId, outRec);
      } else if (guard && (!rec || (Number(rec.v) || 1) < DOC_HASH_VERSION)) {
        outRec = {
          hash: remoteHash, v: DOC_HASH_VERSION,
          modifyTime: remote.modifyTime, at: new Date().toISOString(), path: String(o.path || '')
        };
        try { await guard.put(remote.docId, outRec); } catch (e) { recordError = String((e && e.message) || e); }
      }
      if (guard && typeof guard.recordConflict === 'function') {
        try {
          await guard.recordConflict({
            docId: remote.docId,
            conflictDocId: '',
            reason: effectiveReason,
            reasonText: conflictReasonText(effectiveReason),
            at: new Date().toISOString(),
            path: String(o.path || ''),
            title: base.title
          });
        } catch (e) { /* 留痕失败不拦入库/重写 */ }
      }
      return {
        mode: needSet ? 'rewritten' : 'reattached',
        reason: effectiveReason,
        reasonText: conflictReasonText(effectiveReason),
        noteId: remote.docId,
        attached: true,
        content: content,
        citedDocIds: citedDocIds,
        unresolved: unresolved,
        record: outRec,
        recordError: recordError
      };
    }

    /* 4M: 远端 100006(彻底删除) 不再静默重建 —— 默认本轮 skipped 并留一行提示,
        由调用方弹 Notice / 记 errors; 用户点 Force re-push 或 pushAll(force) 时才重建。 */
    if (remoteDeleted && !o.force) {
      return {
        mode: 'skipped',
        reason: 'deleted_remote',
        reasonText: conflictReasonText('deleted_remote'),
        remoteDeleted: true,
        noteId: existingId,
        content: content,
        citedDocIds: citedDocIds,
        unresolved: unresolved,
        record: null,
        recordError: ''
      };
    }

    if (guard) {
      let reason = '';
      let rec = null;
      let remoteHash = '';
      if (fetchErr) reason = 'fetch_failed';
      else if (remote) {
        try { rec = await guard.get(remote.docId); } catch (e) { rec = null; }   /* 记录读失败 = 无记录 */
        remoteHash = canonicalDocHash(remote.content);
        if (!rec) reason = 'no_record';
        else if ((Number(rec.v) || 1) < DOC_HASH_VERSION && o.bodyUnchanged && !unresolved.length && !unresolvedDebt) {
          /* 旧记录(v1)的 hash 含节点 id, 换算法后必然对不上。本地正文没变时
             不存在要推的改动, 直接把远端当前语义指纹收养为新基线: 不写远端、
             不新建笔记, 只升级记录, 避免升级后第一轮把全部旧笔记误判成冲突。 */
          const adopted = {
            hash: remoteHash,
            v: DOC_HASH_VERSION,
            modifyTime: remote.modifyTime,
            at: new Date().toISOString(),
            path: String(o.path || '')
          };
          let adoptedError = '';
          try { await guard.put(remote.docId, adopted); } catch (e) { adoptedError = String((e && e.message) || e); }
          console.log('[ima-push] 4L: 旧推送记录升级为 v2 语义指纹（本地正文未变）: ' + String(o.path || remote.docId));
          return {
            mode: 'adopted',
            reason: 'legacy_adopted',
            noteId: remote.docId,
            content: content,
            citedDocIds: citedDocIds,
            unresolved: unresolved,
            record: adopted,
            recordError: adoptedError
          };
        } else if (o.bodyUnchanged && !unresolved.length && !unresolvedDebt && String(rec.hash) !== remoteHash) {
          /* 本地没改、远端变了: 4L 的真冲突判据只认「本地也改过」。
             这里既不覆盖远端, 也不另存冲突副本(那只会复制一份旧内容),
             留给拉取/人工处理, 返回 skipped 让调用方如实计数。 */
          console.log('[ima-push] 4L: 本地正文未变但远端已改, 跳过覆盖: ' + String(o.path || remote.docId));
          return {
            mode: 'skipped',
            reason: 'remote_changed',
            reasonText: conflictReasonText('remote_changed'),
            noteId: remote.docId,
            content: content,
            citedDocIds: citedDocIds,
            unresolved: unresolved,
            record: null,
            recordError: ''
          };
        } else if (String(rec.hash) !== remoteHash) reason = 'remote_changed';
      }
      if (reason) {
        /* 冲突: 原笔记一个字不动, 本地内容另存一篇【冲突笔记】 */
        const ctitle = typeof guard.nextConflictTitle === 'function'
          ? await guard.nextConflictTitle(existingId, base.title)
          : base.title + '-冲突';
        const made = await createDoc(o.call, Object.assign({}, base, {
          title: ctitle,
          docId: makeLocalId(now),
          createTime: now,
          modifyTime: now,
          summary: ''
        }));
        const rec = await readBackRecord(o.call, made.noteId, content);
        const reasonText = conflictReasonText(reason);
        /* 冲突原因必须可追溯: 内存记录之外再落一条最近冲突清单(push-records.json) */
        if (typeof guard.recordConflict === 'function') {
          try {
            await guard.recordConflict({
              docId: existingId,
              conflictDocId: made.noteId,
              reason: reason,
              reasonText: reasonText,
              at: new Date().toISOString(),
              path: String(o.path || ''),
              title: ctitle
            });
          } catch (e) { /* 留痕失败不拦冲突副本落库 */ }
        }
        return {
          mode: 'conflict',
          reason: reason,
          reasonText: reasonText,
          error: fetchErr ? String((fetchErr && fetchErr.message) || fetchErr) : '',
          noteId: made.noteId,
          originalNoteId: existingId,
          title: ctitle,
          path: String(o.path || ''),
          name: String(o.title || ''),
          backendVersion: made.backendVersion,
          content: content,
          citedDocIds: citedDocIds,
          unresolved: unresolved,
          record: rec,
          recordError: await rememberRecord(made.noteId, rec)
        };
      }
    }

    if (remote) {
      const saved = await updateDoc(o.call, Object.assign({}, base, {
        docId: remote.docId,
        createTime: remote.createTime || now,
        modifyTime: now,
        backendVersion: remote.backendVersion,
        summary: remote.summary
      }));
      const rec = await readBackRecord(o.call, saved.noteId, content);
      return {
        mode: 'set',
        noteId: saved.noteId,
        backendVersion: saved.backendVersion,
        content: content,
        citedDocIds: citedDocIds,
        unresolved: unresolved,
        record: rec,
        recordError: await rememberRecord(saved.noteId, rec)
      };
    }
  }

  const made = await createDoc(o.call, Object.assign({}, base, {
    docId: makeLocalId(now),
    createTime: now,
    modifyTime: now,
    summary: ''
  }));
  const rec = await readBackRecord(o.call, made.noteId, content);
  const addReason = remoteDeleted ? 'deleted_remote' : '';
  /* Force 重建时才走到这里, 文案必须与「已跳过重建」区分 */
  const addReasonText = addReason ? '远端已删除，已重建' : '';
  if (addReason && guard && typeof guard.recordConflict === 'function') {
    try {
      await guard.recordConflict({
        docId: String(o.existing && o.existing.docId ? o.existing.docId : ''),
        conflictDocId: made.noteId,
        reason: addReason,
        reasonText: addReasonText,
        at: new Date().toISOString(),
        path: String(o.path || ''),
        title: base.title
      });
    } catch (e) { /* 留痕失败不拦重建 */ }
  }
  return {
    mode: 'add',
    reason: addReason,
    reasonText: addReasonText,
    noteId: made.noteId,
    backendVersion: made.backendVersion,
    content: content,
    citedDocIds: citedDocIds,
    unresolved: unresolved,
    record: rec,
    recordError: await rememberRecord(made.noteId, rec)
  };
}

module.exports = {
  MEDIA_TYPE_NOTE: MEDIA_TYPE_NOTE,
  OP_ALL: OP_ALL,
  computeCitedDocIds: computeCitedDocIds,
  parseInline: parseInline,
  markdownToFmt2: markdownToFmt2,
  buildSetDocRequest: buildSetDocRequest,
  buildAddDocRequest: buildAddDocRequest,
  hasWikilinks: hasWikilinks,
  findLinkFile: findLinkFile,
  wikilinkTargets: wikilinkTargets,
  orderPushFiles: orderPushFiles,
  countWords: countWords,
  fetchDoc: fetchDoc,
  createDoc: createDoc,
  updateDoc: updateDoc,
  stableStringify: stableStringify,
  canonicalDocHash: canonicalDocHash,
  stripVolatileFields: stripVolatileFields,
  DOC_HASH_VERSION: DOC_HASH_VERSION,
  conflictReasonText: conflictReasonText,
  pushNote: pushNote
};
