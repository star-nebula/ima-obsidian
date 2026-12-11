'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const BUNDLE = path.join(DIST, 'main.js');

function withFakeObsidian(fn) {
  const fake = {
    Plugin: class {},
    PluginSettingTab: class {},
    Setting: class {},
    Notice: class {},
    Modal: class {},
    requestUrl: async () => ({})
  };
  const original = Module._load;
  Module._load = function (request) {
    if (request === 'obsidian') return fake;
    return original.apply(this, arguments);
  };
  try {
    return fn();
  } finally {
    Module._load = original;
    delete require.cache[require.resolve(BUNDLE)];
  }
}

test('发布包: dist/main.js 自带全部依赖, 只靠一个文件就能加载', () => {
  const P = withFakeObsidian(() => require(BUNDLE));
  assert.strictEqual(typeof P, 'function');
  assert.strictEqual(P.name, 'ImaPushPlugin');
});

test('发布包: 每个本地 require 都能在包内解析到, 不会去磁盘找文件', () => {
  const src = fs.readFileSync(BUNDLE, 'utf8');
  const headers = [...src.matchAll(/__defs\["([^"]+)"\] = function \(module, exports, require\) \{/g)];
  const names = new Set(headers.map((h) => h[1]));
  const resolve = (from, spec) => {
    const parts = from.split('/');
    parts.pop();
    for (const seg of spec.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') parts.pop();
      else parts.push(seg);
    }
    const key = parts.join('/');
    return [key, key + '.js', key + '/index.js'].find((c) => names.has(c)) || '';
  };
  for (let i = 0; i < headers.length; i++) {
    const start = headers[i].index + headers[i][0].length;
    const end = i + 1 < headers.length ? headers[i + 1].index : src.lastIndexOf('module.exports = __require');
    const body = src.slice(start, end);
    for (const m of body.matchAll(/require\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g)) {
      assert.ok(resolve(headers[i][1], m[1]), headers[i][1] + ' 的依赖 ' + m[1] + ' 不在包里');
    }
  }
  assert.ok(names.has('tools/ima-login.js'));
});

test('发布包: dist 与源码一致, 三件套齐全', () => {
  const r = spawnSync(process.execPath, ['tools/build.js', '--check'], { cwd: ROOT, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, (r.stdout || '') + (r.stderr || ''));
  for (const f of ['main.js', 'manifest.json', 'versions.json']) {
    assert.ok(fs.existsSync(path.join(DIST, f)), '缺少 dist/' + f);
  }
  assert.strictEqual(
    fs.readFileSync(path.join(DIST, 'manifest.json'), 'utf8'),
    fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')
  );
  assert.strictEqual(
    fs.readFileSync(path.join(DIST, 'versions.json'), 'utf8'),
    fs.readFileSync(path.join(ROOT, 'versions.json'), 'utf8')
  );
});

test('发布包: 打包进来的模块数与依赖清单一致', () => {
  const src = fs.readFileSync(BUNDLE, 'utf8');
  const names = [...src.matchAll(/__defs\["([^"]+)"\] = function/g)].map((m) => m[1]).sort();
  assert.deepStrictEqual(names, [
    'main.js',
    'note-index.js',
    'note-link.js',
    'note-pull.js',
    'note-push.js',
    'push-records.js',
    'tools/ima-login.js'
  ]);
});
