import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateBrand, validateDraft, eligibleReplies, buildRequest } from '../src/core.mjs';
const brand = { ...JSON.parse(readFileSync(new URL('../config/brand.json', import.meta.url))), configured: true };
test('dash separators are rejected in posts and replies', () => {
  for (const text of ['Books -- always fun', 'Books — always fun', 'Books – always fun']) {
    for (const kind of ['post', 'reply']) assert.throws(() => validateDraft({action:'publish',text},kind,brand));
  }
  assert.equal(validateDraft({action:'publish',text:'A read-aloud favorite.'},'post',brand), 'A read-aloud favorite.');
});
test('unconfigured brands cannot publish', () => {
  assert.throws(() => validateBrand({ ...brand, configured: false }));
  validateBrand(brand);
});
test('Wafer-only routing has no fallback', () => {
  const request = buildRequest('post', brand, {}, []);
  assert.equal(request.model, 'z-ai/glm-5.3-flash');
  assert.deepEqual(request.provider, { only: ['wafer/us'], allow_fallbacks: false });
});
test('post generation can skip a weak draft using empty text', () => {
  assert.equal(validateDraft({ action: 'skip', text: '' }, 'post', brand), null);
  assert.throws(() => validateDraft({ action: 'skip', text: 'Unclear joke.' }, 'post', brand));
});
test('invalid, duplicate and unapproved links are rejected', () => {
  for (const text of ['', 'x'.repeat(501), 'https://evil.example/deal', 'Hello WORLD!']) {
    assert.throws(() => validateDraft({ action: 'publish', text }, 'post', brand, [{ text: 'hello world' }]));
  }
  assert.equal(validateDraft({ action: 'skip' }, 'reply', brand), null);
  assert.equal(validateDraft({ action: 'publish', text: 'A useful tip.' }, 'post', brand), 'A useful tip.');
});
test('do not reply to self, old comments or already handled comments', () => {
  const now = Date.now();
  const comment = { id: '1', username: 'reader', text: 'Question?', timestamp: new Date(now).toISOString() };
  const state = { username: 'brand', replies: [{ targetId: 'done' }] };
  const items = [comment, { ...comment, id: 'self', username: 'brand' }, { ...comment, id: 'done' },
    { ...comment, id: 'old', timestamp: '2020-01-01' }, { ...comment, id: 'empty', text: '' }];
  assert.deepEqual(eligibleReplies(items, state, '123', now, 7).map(x => x.id), ['1']);
});
