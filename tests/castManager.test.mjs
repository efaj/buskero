import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPresentationUrls,
  isCastReceiverUrl,
  sanitizeCastAppId,
} from '../src/ui/castManager.mjs';

test('isCastReceiverUrl, sanitizeCastAppId, and buildPresentationUrls handle URLs and Cast App IDs cleanly', () => {
  assert.equal(isCastReceiverUrl(''), false);
  assert.equal(isCastReceiverUrl('?receiver=0'), false);
  assert.equal(isCastReceiverUrl('?foo=bar&receiver=1'), true);

  assert.equal(sanitizeCastAppId('  EF1A139F  '), 'EF1A139F');
  assert.equal(sanitizeCastAppId('https://bad.url/'), '');
  assert.equal(sanitizeCastAppId('ab'), '');

  assert.deepEqual(buildPresentationUrls('http://127.0.0.1:3000/?receiver=1', ''), [
    'http://127.0.0.1:3000/?receiver=1',
  ]);
  assert.deepEqual(buildPresentationUrls('http://127.0.0.1:3000/?receiver=1', 'EF1A139F'), [
    'cast:EF1A139F',
    'http://127.0.0.1:3000/?receiver=1',
  ]);
});
