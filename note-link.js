'use strict';

/*
  拉取侧双链还原 + 推送侧引用节点构造。
  纯函数模块，不碰 vault、不发请求，供插件调用与单测直接 require。
*/

/* Obsidian 官方限制：文件名里的 # ^ | [ ] 无法用 wikilink 可靠指向
   （0.11.4 起明确提示这类文件链接不工作），只能降级成 markdown 链接。 */
const WIKILINK_UNSAFE = /[#^[\]|]/;
const URL_PLACEHOLDER = 'http://ima.qq.note/note.com';

function escapeAlias(text) {
  return String(text == null ? '' : text).replace(/\|/g, '\\|');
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

function renderInline(nodes, opts, out, links) {
  for (const node of nodes || []) {
    if (!node || typeof node !== 'object') continue;
    if (typeof node.text === 'string') { out.push(node.text); continue; }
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
      default:
        renderInline(node.children, opts, out, links);
    }
  }
  return out;
}

function renderBlock(node, opts, depth, links) {
  const d = depth || 0;
  const kids = (list) => (Array.isArray(list) ? list : []);
  const inline = (n) => renderInline(kids(n.children), opts, [], links).join('');

  switch (node.type) {
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
      const level = Number(node.type.slice(1));
      return '#'.repeat(level) + ' ' + inline(node) + '\n\n';
    }
    case 'p':
      return inline(node) + '\n\n';
    case 'blockquote': {
      const body = kids(node.children).map((c) => renderBlock(c, opts, d, links)).join('');
      return body.replace(/^/gm, '> ');
    }
    case 'ul': case 'ol': {
      const items = kids(node.children).map((c, i) => {
        const marker = node.type === 'ol' ? (i + 1) + '. ' : '- ';
        const body = kids(c.children)
          .map((x) => (x.type === 'p' ? inline(x) : renderBlock(x, opts, d + 1, links).trim()))
          .join('');
        return '  '.repeat(d) + marker + body + '\n';
      });
      return items.join('') + (d === 0 ? '\n' : '');
    }
    case 'code_block': case 'code': {
      const lang = node.language || '';
      return '```' + lang + '\n' + (node.value || inlineText(node)) + '\n```\n\n';
    }
    case 'hr':
      return '---\n\n';
    case 'inline_link': {
      const md = renderLink(node, opts);
      if (links) links.push({ docId: node.docId || '', title: node.title || '', md: md });
      return md;
    }
    default: {
      if (Array.isArray(node.children)) {
        return node.children.map((c) => renderBlock(c, opts, d, links)).join('');
      }
      return node.text ? node.text + '\n\n' : '';
    }
  }
}

/* fmt2 文档 -> markdown
   opts 同 renderLink；返回 { markdown, links, unresolved } */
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
  const markdown = doc.map((n) => renderBlock(n, o, 0, links)).join('').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  const unresolved = links.filter((x) => !(typeof o.resolve === 'function' && o.resolve(x.docId)));
  return { markdown: markdown, links: links, unresolved: unresolved };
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
