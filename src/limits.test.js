'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { MAX_PAYLOAD_BYTES, checkPayload } = require('./limits');

test('accepts a payload under the limit', () => {
  const buf = Buffer.alloc(10);
  assert.strictEqual(checkPayload(buf), buf);
});

test('rejects a payload over the limit', () => {
  assert.throws(() => checkPayload(Buffer.alloc(MAX_PAYLOAD_BYTES + 1)), /too large/);
});
