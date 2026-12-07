// Relay limits: cap payload size and retries before forwarding.
'use strict';

const MAX_PAYLOAD_BYTES = 256 * 1024;
const MAX_RETRIES = 5;

function checkPayload(buf) {
  if (buf.length > MAX_PAYLOAD_BYTES) {
    throw new Error('payload too large: ' + buf.length + ' bytes');
  }
  return buf;
}

module.exports = { MAX_PAYLOAD_BYTES, MAX_RETRIES, checkPayload };
