'use strict';

/*
  推送冲突防护的本地记录: docId -> 上次推送读回的正文 hash + 时间。
  只落在 %LOCALAPPDATA%\ima-obsidian\push-records.json, 不进仓、不进 vault、不记正文。
  记录丢失(重装/换机/被清)一律视为冲突: 宁可多存一份【冲突笔记】, 也不静默覆盖。
*/

const fs = require('fs');
const os = require('os');
const path = require('path');

const STORE_DIR = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'ima-obsidian');
const STORE_FILE = path.join(STORE_DIR, 'push-records.json');

function emptyStore() {
  return { version: 1, docs: {}, conflicts: {}, lastConflicts: [] };
}

function normalizeStore(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  return {
    version: 1,
    docs: d.docs && typeof d.docs === 'object' ? d.docs : {},
    conflicts: d.conflicts && typeof d.conflicts === 'object' ? d.conflicts : {},
    /* 最近冲突留痕: 只记编号/原因/路径/标题, 不记正文 */
    lastConflicts: Array.isArray(d.lastConflicts) ? d.lastConflicts.slice(0, LAST_CONFLICTS_MAX) : []
  };
}

const LAST_CONFLICTS_MAX = 50;

/* 读坏文件当作空库: 空库 = 无记录 = 下次推送走冲突分支, 只会多存不会覆盖 */
function readStore(file) {
  try {
    return normalizeStore(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (e) {
    return emptyStore();
  }
}

/* 先写临时文件再原子改名, 避免写一半断电留下坏 JSON */
function writeStore(data, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(normalizeStore(data)), 'utf8');
  fs.renameSync(tmp, file);
}

function pad2(n) {
  return (n < 10 ? '0' : '') + n;
}

/* 冲突笔记标题里的时间戳: YYYYMMDD-HHmm(本地时区) */
function stampOf(at) {
  const d = at instanceof Date ? at : new Date(at == null ? Date.now() : at);
  if (isNaN(d.getTime())) return stampOf(new Date());
  return String(d.getFullYear()) + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
    '-' + pad2(d.getHours()) + pad2(d.getMinutes());
}

/* 标题清洗: 文件名非法字符换空格, 截断到 60 字, 空标题回落「笔记」 */
function safeTitle(title) {
  const t = String(title == null ? '' : title).replace(/[\\/:*?"<>|\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.slice(0, 60) || '笔记';
}

function conflictTitle(baseTitle, at) {
  return '【冲突笔记】' + safeTitle(baseTitle) + '-' + stampOf(at);
}

class PushRecords {
  constructor(file) {
    this.file = file || STORE_FILE;
    this.data = readStore(this.file);
  }

  get(docId) {
    const rec = this.data.docs[String(docId)];
    if (!rec || !rec.hash) return null;
    return {
      hash: String(rec.hash),
      /* 旧记录没有 v 字段, 按 v1(含节点 id 的旧算法)处理, 交给推送侧一次性收养 */
      v: Number(rec.v) || 1,
      at: rec.at || '',
      modifyTime: Number(rec.modifyTime) || 0,
      path: String(rec.path || '')
    };
  }

  put(docId, rec) {
    const r = rec || {};
    this.data.docs[String(docId)] = {
      hash: String(r.hash || ''),
      v: Number(r.v) || 2,
      at: r.at || new Date().toISOString(),
      modifyTime: Number(r.modifyTime) || 0,
      /* 推送时的本地相对路径: 拉取侧 docId -> 本地文件名 的兜底映射 */
      path: String(r.path || '')
    };
    this.save();
  }

  drop(docId) {
    if (this.data.docs[String(docId)]) {
      delete this.data.docs[String(docId)];
      this.save();
    }
  }

  /* 同一篇在同一分钟连续冲突时追加 -2 / -3..., 保证两篇冲突笔记不同名。
     只记上次时间戳与序号, 不记标题原文。 */
  nextConflictTitle(sourceDocId, baseTitle, at) {
    const when = at instanceof Date ? at : new Date(at == null ? Date.now() : at);
    const stamp = stampOf(when);
    const key = String(sourceDocId);
    const last = this.data.conflicts[key];
    const seq = last && last.stamp === stamp ? (Number(last.seq) || 1) + 1 : 1;
    this.data.conflicts[key] = { stamp: stamp, seq: seq };
    this.save();
    const base = conflictTitle(baseTitle, when);
    return seq > 1 ? base + '-' + seq : base;
  }

  recordConflict(entry) {
    const e = entry || {};
    this.data.lastConflicts.unshift({
      docId: String(e.docId || ''),
      conflictDocId: String(e.conflictDocId || ''),
      reason: String(e.reason || ''),
      reasonText: String(e.reasonText || ''),
      at: e.at || new Date().toISOString(),
      path: String(e.path || ''),
      title: String(e.title || '')
    });
    if (this.data.lastConflicts.length > LAST_CONFLICTS_MAX)
      this.data.lastConflicts.length = LAST_CONFLICTS_MAX;
    this.save();
    return this.data.lastConflicts[0];
  }

  save() {
    try {
      writeStore(this.data, this.file);
      return true;
    } catch (e) {
      return false;
    }
  }
}

module.exports = {
  STORE_DIR: STORE_DIR,
  STORE_FILE: STORE_FILE,
  LAST_CONFLICTS_MAX: LAST_CONFLICTS_MAX,
  PushRecords: PushRecords,
  conflictTitle: conflictTitle,
  stampOf: stampOf,
  safeTitle: safeTitle
};
