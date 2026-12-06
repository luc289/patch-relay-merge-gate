'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { classifyBump } = require('./relay');

test('classifies bumps', () => {
  assert.strictEqual(classifyBump('2.24.1', '2.24.3'), 'PATCH');
  assert.strictEqual(classifyBump('3.3.0', '3.4.0'), 'MINOR');
  assert.strictEqual(classifyBump('v1.9.9', 'v2.0.0'), 'MAJOR');
});
