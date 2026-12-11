'use strict';

/*
  推送侧：markdown -> fmt2 节点树，以及 add_doc / set_doc 请求体构造。
  纯函数模块，不碰 vault、不发请求，供插件调用与单测直接 require。

  请求体结构对齐客户端扩展 4.64.3 的 convertSetDocRequest / convertAddDocRequest
  （来源：ima.copilot 本地扩展 assets/ima-background.ts.js）。
*/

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
  return {
    doc_info: docInfo(d, true),
    is_guide_doc: false,
    words_num: Number(d.wordsNum || 0)
  };
}

module.exports = {
  MEDIA_TYPE_NOTE: MEDIA_TYPE_NOTE,
  OP_ALL: OP_ALL,
  computeCitedDocIds: computeCitedDocIds,
  parseInline: parseInline,
  markdownToFmt2: markdownToFmt2,
  buildSetDocRequest: buildSetDocRequest,
  buildAddDocRequest: buildAddDocRequest
};
