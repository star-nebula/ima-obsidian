#!/usr/bin/env node
'use strict';

/*
  发布打包: 把 main.js 与它 require 的本地模块合成一个 dist/main.js。
  Obsidian 只加载插件目录下的 main.js, 多文件源码直接拷过去会 Cannot find module。

  用法:
    node tools/build.js           生成 dist/main.js + 拷贝 manifest/versions
    node tools/build.js --check   只校验 dist 是否与源码一致(CI/提交前用)

  产物是确定性的: 不写时间戳、不写绝对路径, 同一份源码永远生成同一份字节。
*/

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const ENTRY = 'main.js';
const COPY_FILES = ['manifest.json', 'versions.json'];
const LOCAL_RE = /require\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g;

function norm(p) {
  return p.split(path.sep).join('/');
}

function resolveFile(baseRel) {
  const candidates = [baseRel, baseRel + '.js', baseRel + '/index.js'];
  for (const c of candidates) {
    const abs = path.join(ROOT, c);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return norm(path.relative(ROOT, abs));
  }
  throw new Error('build: 找不到本地依赖 ' + baseRel);
}

/* 从入口出发, 把可达的本地模块全部收进来(广度优先, 顺序固定) */
function collectModules(entryRel) {
  const modules = new Map();
  const queue = [entryRel];
  while (queue.length) {
    const rel = queue.shift();
    if (modules.has(rel)) continue;
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
    modules.set(rel, src);
    LOCAL_RE.lastIndex = 0;
    let m;
    while ((m = LOCAL_RE.exec(src))) {
      const base = path.posix.join(path.posix.dirname(rel), m[2]);
      const target = resolveFile(norm(base));
      if (!modules.has(target)) queue.push(target);
    }
  }
  return modules;
}

const RUNTIME = [
  "'use strict';",
  '/* 由 tools/build.js 生成, 不要手改; 改源码后运行 node tools/build.js */',
  'var __defs = Object.create(null);',
  'var __cache = Object.create(null);',
  'function __resolve(from, spec) {',
  "  var parts = from.split('/');",
  '  parts.pop();',
  "  spec.split('/').forEach(function (seg) {",
  "    if (!seg || seg === '.') return;",
  "    if (seg === '..') parts.pop(); else parts.push(seg);",
  '  });',
  "  var key = parts.join('/');",
  '  var cands = [key, key + ".js", key + "/index.js"];',
  '  for (var i = 0; i < cands.length; i++) {',
  '    if (Object.prototype.hasOwnProperty.call(__defs, cands[i])) return cands[i];',
  '  }',
  '  throw new Error(\'bundle: cannot resolve "\' + spec + \'" from "\' + from + \'"\');',
  '}',
  'function __make(from) {',
  '  var req = function (spec) { return __require(from, spec); };',
  '  req.main = typeof require !== "undefined" ? require.main : undefined;',
  '  return req;',
  '}',
  'function __require(from, spec) {',
  "  if (spec.charAt(0) !== '.') return require(spec);",
  '  var key = __resolve(from, spec);',
  '  if (__cache[key]) return __cache[key].exports;',
  '  var mod = { exports: {} };',
  '  __cache[key] = mod;',
  '  __defs[key](mod, mod.exports, __make(key));',
  '  return mod.exports;',
  '}',
  ''
].join('\n');

function render(modules) {
  const names = [...modules.keys()].sort();
  const parts = [RUNTIME];
  for (const name of names) {
    parts.push('__defs[' + JSON.stringify(name) + '] = function (module, exports, require) {');
    parts.push(modules.get(name).replace(/\s+$/, ''));
    parts.push('};');
    parts.push('');
  }
  parts.push('module.exports = __require("bundle.js", "./' + ENTRY + '");');
  parts.push('');
  return parts.join('\n');
}

function main() {
  const check = process.argv.includes('--check');
  const modules = collectModules(ENTRY);
  const bundle = render(modules);
  const outFile = path.join(DIST, 'main.js');
  const lf = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

  if (check) {
    const current = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : '';
    if (current !== bundle) {
      console.error('dist/main.js 与源码不一致, 请运行 node tools/build.js');
      process.exit(1);
    }
    for (const f of COPY_FILES) {
      const a = path.join(ROOT, f);
      const b = path.join(DIST, f);
      if (!fs.existsSync(b) || lf(a) !== lf(b)) {
        console.error('dist/' + f + ' 与仓库根不一致, 请运行 node tools/build.js');
        process.exit(1);
      }
    }
    console.log('dist 已是最新: ' + modules.size + ' 个模块, ' + Buffer.byteLength(bundle) + ' 字节');
    return;
  }

  fs.mkdirSync(DIST, { recursive: true });
  fs.writeFileSync(outFile, bundle, 'utf8');
  for (const f of COPY_FILES) {
    fs.writeFileSync(path.join(DIST, f), lf(path.join(ROOT, f)), 'utf8');
  }
  console.log('已生成 dist/main.js: ' + modules.size + ' 个模块, ' + Buffer.byteLength(bundle) + ' 字节');
  console.log('模块: ' + [...modules.keys()].sort().join(', '));
}

main();
