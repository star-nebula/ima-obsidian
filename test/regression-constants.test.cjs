'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');

test('15 拉取白名单一个字没变', () => {
  assert.ok(src.includes('const PULLABLE_TYPES = new Set([1, 3, 4, 5, 7, 9, 13, 14, 15, 20, 21]);'));
});

test('16 大小上限与递归上限一个字没变', () => {
  assert.ok(src.includes('const MAX_DEPTH = 8;'));
  assert.ok(src.includes('const MAX_ENTRIES = 2000;'));
  for (const line of [
    '7: 10 * MB',
    '13: 10 * MB',
    '1: 200 * MB',
    '21: 50 * MB'
  ]) assert.ok(src.includes(line), line);
});

test('17 拉取绝不覆盖本地：冲突分支仍在', () => {
  assert.ok(src.includes('本地与远端内容不同，为保护本地修改未覆盖'));
});
