'use strict';

/*
  docId -> 本地路径索引 (拉取侧双链 resolve 用)。
  纯函数 + 内存索引，不读磁盘、不发请求；持久化由插件负责。
  索引的真源是本地笔记 frontmatter 里的 ima_note_id —— 索引文件只是缓存，
  丢了/坏了都能从 vault 重新扫出来。
*/

const INDEX_VERSION = 1;
const FM_KEY = 'ima_note_id';

/* 极简 frontmatter 读取：只认 `key: value` 与 `key: "value"` 两种写法，
   不引入 YAML 解析（插件零依赖约定）。找不到返回 null。 */
function frontmatterField(text, key) {
  const m = String(text == null ? '' : text).match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  for (const line of m[1].split(/\r?\n/)) {
    const km = line.match(/^\s*([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!km || km[1] !== key) continue;
    let v = km[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    return v === '' ? null : v;
  }
  return null;
}

/* knowledge 列表的 media_id 有两种:
   note_<uid>_<noteId> 与 note_cls1_<32位hex>_<noteId>（新笔记）。
   noteId 永远是最后一个下划线段；只接受纯数字，避免把 markdown_/folder_ 误判成笔记。 */
function noteIdFromMediaId(mediaId) {
  const s = String(mediaId == null ? '' : mediaId);
  if (!s.startsWith('note_')) return '';
  const parts = s.split('_');
  const last = parts[parts.length - 1] || '';
  return /^\d+$/.test(last) ? last : '';
}

function isNoteEntry(entry) {
  if (!entry) return false;
  return entry.mediaType === 11 || noteIdFromMediaId(entry.mediaId) !== '';
}

function titleFromPath(path) {
  const base = String(path || '').split('/').pop() || '';
  return base.replace(/\.md$/i, '');
}

class NoteIndex {
  constructor(map) {
    this.map = map instanceof Map ? map : new Map();
  }
  get(docId) {
    return this.map.get(String(docId)) || null;
  }
  set(docId, rec) {
    const id = String(docId || '');
    if (!id || !rec || !rec.path) return this;
    this.map.set(id, { title: String(rec.title || titleFromPath(rec.path)), path: String(rec.path) });
    return this;
  }
  size() { return this.map.size; }
  toJSON() {
    const entries = {};
    for (const [id, rec] of this.map) entries[id] = { title: rec.title, path: rec.path };
    return { version: INDEX_VERSION, entries: entries };
  }
  static fromJSON(text) {
    const obj = typeof text === 'string' ? JSON.parse(text) : text;
    if (!obj || obj.version !== INDEX_VERSION || !obj.entries || typeof obj.entries !== 'object') {
      throw new Error('note-index 版本或结构不符');
    }
    const idx = new NoteIndex();
    for (const id of Object.keys(obj.entries)) {
      const rec = obj.entries[id];
      if (rec && rec.path) idx.set(id, rec);
    }
    return idx;
  }
}

/* files: [{path, text}] -> NoteIndex；同一 docId 出现多次时后写覆盖（vault 内重名副本少见） */
function buildFromFiles(files) {
  const idx = new NoteIndex();
  for (const f of files || []) {
    if (!f || !f.path || !/\.md$/i.test(f.path)) continue;
    const id = frontmatterField(f.text, FM_KEY);
    if (!id) continue;
    idx.set(id, { title: titleFromPath(f.path), path: f.path });
  }
  return idx;
}

/* 缓存索引里任何一条路径已不在 vault -> 判为失效（文件被移动/改名/删除） */
function isStale(idx, exists) {
  if (!idx || !(idx instanceof NoteIndex)) return true;
  for (const id of idx.map.keys()) {
    const rec = idx.get(id);
    if (!rec || !exists(rec.path)) return true;
  }
  return false;
}

module.exports = {
  INDEX_VERSION: INDEX_VERSION,
  FM_KEY: FM_KEY,
  frontmatterField: frontmatterField,
  noteIdFromMediaId: noteIdFromMediaId,
  isNoteEntry: isNoteEntry,
  titleFromPath: titleFromPath,
  NoteIndex: NoteIndex,
  buildFromFiles: buildFromFiles,
  isStale: isStale
};
