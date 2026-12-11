'use strict';

/*
  拉取侧双链还原 + 推送侧引用节点构造。
  纯函数模块，不碰 vault、不发请求，供插件调用与单测直接 require。
*/

/* Obsidian 官方限制：文件名里的 # ^ | [ ] 无法用 wikilink 可靠指向
   （0.11.4 起明确提示这类文件链接不工作），只能降级成 markdown 链接。 */
const WIKILINK_UNSAFE = /[#^[\]|]/;
const URL_PLACEHOLDER = 'http://ima.qq.note/note.com';

/* 双链显示文本(别名)里的语法字符要转义, 否则会被 Obsidian 当成别名分隔符/标题/块引用/[[]] 边界。
   目标路径本身含这些字符时 wikilink 无法可靠解析, 由 renderLink 降级成 markdown 链接。 */
function escapeAlias(text) {
  return String(text == null ? '' : text).replace(/([|\[\]#^])/g, '\\$1');
}

function escapeMarkdownText(text) {
  return String(text == null ? '' : text).replace(/([\[\]])/g, '\\$1');
}

function isWikilinkSafe(name) {
  return !WIKILINK_UNSAFE.test(String(name == null ? '' : name));
}

function encodePath(path) {
  /* encodeURI 不转 # 和 ?，但 markdown 链接里它们会被当成锚点/查询串，必须转义 */
  return encodeURI(String(path))
    .replace(/#/g, '%23')
    .replace(/\?/g, '%3F')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29');
}

function toWikilink(target, alias) {
  const name = String(target);
  if (alias == null || String(alias) === name) return '[[' + name + ']]';
  return '[[' + name + '|' + escapeAlias(alias) + ']]';
}

function toMarkdownLink(text, path) {
  return '[' + escapeMarkdownText(text == null ? path : text) + '](' + encodePath(path) + ')';
}

/* 行内代码：定界符长度大于内容里最长的反引号串；首尾是反引号时补空格（CommonMark 规则） */
function codeSpan(text) {
  const body = String(text == null ? '' : text);
  const runs = body.match(/`+/g) || [];
  const fence = '`'.repeat(Math.max(1, ...runs.map(r => r.length)) + (runs.length ? 1 : 0));
  const pad = /^`|`$/.test(body) ? ' ' : '';
  return fence + pad + body + pad + fence;
}

/* 文本节点上的格式标记：code -> italic -> bold，首尾空白留在标记外，避免 Markdown 不识别 */
function wrapTextNode(node) {
  const raw = String(node.text == null ? '' : node.text);
  if (!node.bold && !node.italic && !node.code) return raw;
  const m = raw.match(/^(\s*)([\s\S]*?)(\s*)$/);
  const lead = m[1];
  const core = m[2];
  const trail = m[3];
  if (!core.trim()) return raw;
  let s = core;
  if (node.code) s = codeSpan(s);
  if (node.italic) s = '*' + s + '*';
  if (node.bold) s = '**' + s + '**';
  return lead + s + trail;
}

/* ima 的列表不是 ul/ol 容器，而是带 indent/listStyleType 的段落 */
function isListParagraph(node) {
  return !!node && node.type === 'p' && Number(node.indent) > 0 && !!node.listStyleType;
}

function isOrderedStyle(style) {
  return /^(decimal|lowerAlpha|upperAlpha|lowerRoman|upperRoman)$/i.test(String(style || ''));
}

/* 单条引用 -> md 片段
   opts.resolve(docId) -> { title, path } | null
   opts.missing: 'wikilink'（默认，悬空链可点开新建）| 'text' | 'skip' */
function renderLink(node, opts) {
  const o = opts || {};
  const docId = node && node.docId ? String(node.docId) : '';
  const rawTitle = node && node.title ? String(node.title) : (docId || '链接');
  if (!docId) return toMarkdownLink(rawTitle, node && node.url ? node.url : rawTitle);

  const hit = typeof o.resolve === 'function' ? o.resolve(docId) : null;
  const target = hit && hit.title ? String(hit.title) : rawTitle;
  const path = hit && hit.path ? String(hit.path) : target + '.md';
  const policy = o.missing || 'wikilink';

  if (!hit) {
    if (policy === 'skip') return '';
    if (policy === 'text') return escapeMarkdownText(rawTitle);
  }
  if (!isWikilinkSafe(target)) return toMarkdownLink(rawTitle, path);
  const alias = rawTitle === target ? null : rawTitle;
  return toWikilink(target, alias);
}

function inlineText(node) {
  if (!node) return '';
  if (typeof node.text === 'string') return node.text;
  if (Array.isArray(node.children)) return node.children.map(inlineText).join('');
  return '';
}

function degrade(state, node) {
  if (!state || !Array.isArray(state.degraded)) return;
  const text = inlineText(node);
  state.degraded.push({ type: String((node && node.type) || 'unknown'), text: text });
}

function renderInline(nodes, opts, out, links, state) {
  for (const node of nodes || []) {
    if (!node || typeof node !== 'object') continue;
    if (typeof node.text === 'string') { out.push(wrapTextNode(node)); continue; }
    switch (node.type) {
      case 'inline_link': {
        const md = renderLink(node, opts);
        out.push(md);
        if (links) links.push({ docId: node.docId || '', title: node.title || '', md: md });
        break;
      }
      case 'a':
        out.push(toMarkdownLink(inlineText(node) || node.url || '', node.url || ''));
        break;
      case 'img':
        out.push('![' + (node.title || '') + '](' + (node.url || '') + ')');
        break;
      /* 未知行内节点：降级纯文本并记账，绝不让整篇丢内容 */
      default: {
        degrade(state, node);
        out.push(inlineText(node));
      }
    }
  }
  return out;
}

function listMarker(node, state) {
  const indent = Math.max(0, Number(node.indent || 1) - 1);
  const pad = '  '.repeat(indent);
  if (!isOrderedStyle(node.listStyleType)) return pad + '- ';
  const key = String(node.listGroup || ('solo@' + indent));
  const counters = (state && state.listCounters) || new Map();
  let n;
  if (node.listStart != null && Number(node.listStart) > 0) {
    n = Number(node.listStart);
  } else {
    n = (counters.get(key) || 0) + 1;
  }
  counters.set(key, n);
  if (state) state.listCounters = counters;
  return pad + n + '. ';
}

function codeBlockText(node) {
  if (typeof node.value === 'string') return node.value;
  if (Array.isArray(node.children) && node.children.length) {
    return node.children.map((c) => inlineText(c)).join('\n');
  }
  return inlineText(node);
}

function renderBlock(node, opts, depth, links, state) {
  const d = depth || 0;
  const kids = (list) => (Array.isArray(list) ? list : []);
  const inline = (n) => renderInline(kids(n.children), opts, [], links, state).join('');

  switch (node.type) {
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
      const level = Number(node.type.slice(1));
      return '#'.repeat(level) + ' ' + inline(node) + '\n\n';
    }
    case 'p':
      /* 列表项: ima 用 p + indent/listStyleType 表达，缩进层级 = indent - 1 */
      if (isListParagraph(node)) {
        const body = inline(node).replace(/\s+$/, '');
        const marker = listMarker(node, state);
        return (body ? marker + body : marker.trimEnd()) + '\n';
      }
      return inline(node) + '\n\n';
    case 'blockquote': {
      const body = kids(node.children).map((c) => renderBlock(c, opts, d, links, state)).join('');
      return body.replace(/^/gm, '> ');
    }
    case 'ul': case 'ol': {
      const items = kids(node.children).map((c, i) => {
        const marker = node.type === 'ol' ? (i + 1) + '. ' : '- ';
        const body = kids(c.children)
          .map((x) => (x.type === 'p' ? inline(x) : renderBlock(x, opts, d + 1, links, state).trim()))
          .join('');
        return '  '.repeat(d) + marker + body + '\n';
      });
      return items.join('') + (d === 0 ? '\n' : '');
    }
    case 'code_block': case 'code': {
      const lang = node.language || '';
      return '```' + lang + '\n' + codeBlockText(node) + '\n```\n\n';
    }
    case 'hr':
      return '---\n\n';
    case 'inline_link': {
      const md = renderLink(node, opts);
      if (links) links.push({ docId: node.docId || '', title: node.title || '', md: md });
      return md;
    }
    default: {
      /* 未知块级节点：降级纯文本并记账，绝不让整篇丢内容 */
      degrade(state, node);
      const text = inlineText(node);
      return text ? text + '\n\n' : '';
    }
  }
}

/* fmt2 文档 -> markdown
   opts 同 renderLink；返回 { markdown, links, unresolved, degraded } */
function renderFmt2Doc(content, opts) {
  let doc;
  if (typeof content === 'string') {
    try { doc = JSON.parse(content); }
    catch (e) { throw new Error('fmt2 content 不是合法 JSON'); }
  } else {
    doc = content;
  }
  if (!Array.isArray(doc)) throw new Error('fmt2 根节点必须是数组');

  const o = opts || {};
  const links = [];
  const state = { degraded: [], listCounters: new Map() };
  const parts = [];
  let prevList = false;
  for (const n of doc) {
    const list = isListParagraph(n) || (n && (n.type === 'ul' || n.type === 'ol'));
    const md = renderBlock(n, o, 0, links, state);
    if (prevList && !list && md.trim()) parts.push('\n');
    parts.push(md);
    prevList = list;
  }
  const markdown = parts.join('').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  const unresolved = links.filter((x) => !(typeof o.resolve === 'function' && o.resolve(x.docId)));
  return { markdown: markdown, links: links, unresolved: unresolved, degraded: state.degraded };
}

function extractInlineLinks(content) {
  let doc;
  if (typeof content === 'string') {
    try { doc = JSON.parse(content); }
    catch (e) { return []; }
  } else {
    doc = content;
  }
  const out = [];
  const walk = (n) => {
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (!n || typeof n !== 'object') return;
    if (n.type === 'inline_link') out.push({ docId: n.docId || '', title: n.title || '', mediaType: n.mediaType });
    if (Array.isArray(n.children)) n.children.forEach(walk);
  };
  walk(doc);
  return out;
}

/* 推送侧预留：与客户端 ble() 同形，等方案 A 打通后直接塞进 fmt2 */
function toInlineLinkNode(ref) {
  const r = ref || {};
  if (!r.docId) throw new Error('toInlineLinkNode 需要 docId');
  if (!r.title) throw new Error('toInlineLinkNode 需要 title');
  const node = {
    type: 'inline_link',
    url: r.url || URL_PLACEHOLDER,
    title: String(r.title),
    target: '_blank',
    displayStyle: 'icon-text',
    children: [{ text: '' }],
    mediaType: r.mediaType == null ? 11 : r.mediaType,
    docId: String(r.docId)
  };
  if (r.mediaId) node.mediaId = String(r.mediaId);
  if (r.coverUrl) node.coverUrl = String(r.coverUrl);
  return node;
}

module.exports = {
  isWikilinkSafe: isWikilinkSafe,
  escapeAlias: escapeAlias,
  toWikilink: toWikilink,
  toMarkdownLink: toMarkdownLink,
  renderLink: renderLink,
  renderFmt2Doc: renderFmt2Doc,
  extractInlineLinks: extractInlineLinks,
  toInlineLinkNode: toInlineLinkNode
};
