import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../scheduler/worker.mjs';

test('hosted timer dispatches the enabled-account workflow mode', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, request) => {
    assert.equal(url, 'https://api.github.com/repos/rizzmasterhelpteam/threads-auto/actions/workflows/multi.yml/dispatches');
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.Authorization, 'Bearer test-token');
    assert.deepEqual(JSON.parse(request.body), {
      ref: 'main',
      inputs: { account: 'all', mode: 'scheduled' },
    });
    return new Response(null, { status: 204 });
  });
  await worker.scheduled({}, { GITHUB_DISPATCH_TOKEN: 'test-token' });
  assert.equal(fetch.mock.callCount(), 1);
});

test('hosted timer surfaces dispatch failures without exposing credentials', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('test-token', { status: 403 }));
  await assert.rejects(
    worker.scheduled({}, { GITHUB_DISPATCH_TOKEN: 'test-token' }),
    { message: 'GitHub workflow dispatch failed (HTTP 403).' },
  );
});
