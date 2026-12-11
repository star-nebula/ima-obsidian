'use strict';

/*
  ima 笔记拉取：fmt2 -> renderFmt2Doc -> 本地 md。
  vault 与网络都从 deps 注入，模块本身不 require('obsidian')，可在临时目录单测。

  deps:
    getFmt2(noteId) -> Promise<string>         官方 get_doc_content 的 data.content
    index               具备 get(docId) 的索引
    exists(path) -> boolean
    readText(path) -> Promise<string>
    writeText(path, text) -> Promise<void>
    stripFrontmatter(text) -> string
    hash(text) -> string
    missing?            'wikilink' | 'text' | 'skip'（交给 note-link）
    onIndex?(docId, {title, path})
*/

const noteLink = require('./note-link.js');
const noteIndex = require('./note-index.js');

function frontmatterFor(entry, noteId) {
  const lines = ['---', 'ima_note_id: "' + noteId + '"'];
  if (entry && entry.mediaId) lines.push('ima_media_id: "' + String(entry.mediaId) + '"');
  if (entry && entry.kbName) lines.push('ima_kb: "' + String(entry.kbName).replace(/"/g, '\\"') + '"');
  lines.push('---', '');
  return lines.join('\n');
}

/*
  拉取侧 resolve 索引: 先查 vault 里的 frontmatter 索引(改名后仍指向新路径),
  查不到再退回推送记录里的本地路径(docId -> 推送时的相对路径)。
  退回项必须仍在 vault 里 —— 改名/删除后的旧记录不能造出一个假链接。
*/
function composeIndex(primary, records, exists) {
  return {
    get(docId) {
      const id = String(docId == null ? '' : docId);
      if (!id) return null;
      const hit = primary && typeof primary.get === 'function' ? primary.get(id) : null;
      if (hit && hit.path) return hit;
      const rec = records && typeof records.get === 'function' ? records.get(id) : null;
      if (!rec || !rec.path) return null;
      if (typeof exists === 'function' && !exists(rec.path)) return null;
      return { title: noteIndex.titleFromPath(rec.path), path: rec.path };
    }
  };
}

/* entry: {mediaId, title, kbName}；targetPath: vault 相对路径
   返回 { result: 'created'|'same'|'conflict', markdown, unresolved, noteId } */
async function pullNoteFile(deps, entry, targetPath) {
  const noteId = noteIndex.noteIdFromMediaId(entry && entry.mediaId)
    || String((entry && (entry.noteId || entry.docId)) || '');
  if (!noteId) throw new Error('笔记条目缺少 note_id');

  const raw = await deps.getFmt2(noteId);
  if (!raw || !String(raw).trim()) throw new Error('笔记内容为空');

  const rendered = noteLink.renderFmt2Doc(raw, {
    resolve: (id) => deps.index.get(id),
    missing: deps.missing || 'wikilink'
  });
  const body = frontmatterFor(entry, noteId) + rendered.markdown;

  if (deps.exists(targetPath)) {
    const local = await deps.readText(targetPath);
    const same = deps.hash(deps.stripFrontmatter(local)) === deps.hash(deps.stripFrontmatter(body));
    return { result: same ? 'same' : 'conflict', markdown: body, unresolved: rendered.unresolved, noteId: noteId };
  }

  await deps.writeText(targetPath, body);
  if (typeof deps.onIndex === 'function') {
    deps.onIndex(noteId, { title: noteIndex.titleFromPath(targetPath), path: targetPath });
  }
  return { result: 'created', markdown: body, unresolved: rendered.unresolved, noteId: noteId };
}

module.exports = {
  frontmatterFor: frontmatterFor,
  composeIndex: composeIndex,
  pullNoteFile: pullNoteFile
};
