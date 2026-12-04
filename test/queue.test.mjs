import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { batchRequest, validateBatch, livePosts, queueAvailability, dueDrafts, prepareQueue, scheduleNextPost, WRITER_MODEL } from '../src/queue.mjs';
import { dayPlan } from '../src/strategy.mjs';

const brand = JSON.parse(readFileSync(new URL('../config/brand-2.json', import.meta.url)));
const now = Date.parse('2026-12-02T18:00:00Z');

test('one pinned writer request contains the batch and review conversations', () => {
  const request = batchRequest(brand, 8, [], true);
  assert.equal(request.model, WRITER_MODEL);
  assert.equal(request.model, 'deepseek/deepseek-v4-flash-0731');
  assert.deepEqual(request.provider.only, ['relace/fp4']);
  assert.equal(request.provider.allow_fallbacks, false);
  const context = JSON.parse(request.messages[1].content);
  assert.equal(context.count, 8);
  assert.equal(context.conversations.length, 5);
  assert.equal(context.brand.books.length, 4);
});

test('batch validates promotion links, copies and duplicate posts', () => {
  const batch = { posts: [
    { kind: 'everyday', text: 'Why is the one missing sock always the one you need?', bookAsin: null },
    { kind: 'promotion', text: 'Meet Milo in Oh, Moose! What Did You Do? https://www.amazon.com/dp/B0HQT9JHYK', bookAsin: 'B0HQT9JHYK' },
  ], replies: [] };
  assert.equal(validateBatch(batch, brand, 2, []).posts.length, 2);
  assert.throws(() => validateBatch({ ...batch, posts: [batch.posts[0], batch.posts[0]] }, brand, 2, []));
  assert.throws(() => validateBatch(batch, brand, 2, [], false, false));
  assert.throws(() => validateBatch({ ...batch, posts: [{ ...batch.posts[0], text: 'The coffee is cold again.' }, batch.posts[1]] }, brand, 2, []));
  assert.throws(() => validateBatch({ ...batch, posts: [batch.posts[0], { ...batch.posts[1], bookAsin: 'bad' }] }, brand, 2, []));
});

test('deleted duplicates and legacy deletion notes do not consume live slots', () => {
  const timestamp = new Date(now - 7200000).toISOString();
  assert.equal(livePosts([{ timestamp }, { timestamp, deletedAt: timestamp }, {
    timestamp, note: 'Duplicate - published by mistake, DELETED 2026-12-02',
  }], now).length, 1);
});

test('late runs keep due drafts in order, including drafts marked missed by the old scheduler', () => {
  const state = { posts: [], queue: { date: '2026-12-01', posts: ['missed', 'held-validation', 'queued', 'queued'].map((status, id) => ({ id, status, text: 'An evergreen thought' })) } };
  prepareQueue(state, now);
  assert.deepEqual(dueDrafts(state.queue).map(post => post.id), [0, 2, 3]);
  assert.equal(state.queue.posts[0].status, 'queued');
});

test('spacing, live caps and pending state prevent publication at any hour', () => {
  const state = { posts: [] };
  assert.equal(queueAvailability(state, now), null);
  state.posts = [{ timestamp: new Date(now - 1800000).toISOString() }];
  assert.match(queueAvailability(state, now), /60 minutes/);
  state.posts = Array.from({ length: 8 }, () => ({ timestamp: new Date(now - 7200000).toISOString() }));
  assert.match(queueAvailability(state, now), /cap reached/);
  state.posts = [];
  state.pending = { text: 'Uncertain post' };
  assert.match(queueAvailability(state, now), /reconciliation/);
  assert.equal(queueAvailability({ posts: [] }, Date.parse('2026-12-02T12:59:00Z')), null);
  assert.equal(queueAvailability({ posts: [] }, Date.parse('2026-07-02T11:59:00Z')), null);
});

test('IST midnight retains drafts and resets only the successful daily target', () => {
  const midnight = Date.parse('2026-12-02T18:30:00Z');
  const state = { posts: [{timestamp: new Date(midnight - 600000).toISOString()}],
    queue: {date:'2026-12-02',posts:[{status:'queued',text:'A timeless joke'},{status:'queued',text:'Tonight is the night'}]} };
  prepareQueue(state, midnight - 1000, () => 0.5);
  const due = state.nextPostAt;
  prepareQueue(state, midnight, () => 0);
  assert.equal(state.dailyPlan.date, '2026-12-03');
  assert.equal(state.dailyPlan.target, 6);
  assert.equal(state.nextPostAt, due);
  assert.deepEqual(state.queue.posts.map(post => post.status), ['queued','retired-time-sensitive']);
  assert.match(queueAvailability(state, midnight), /60 minutes/);
  state.posts = [];
  assert.equal(queueAvailability({...state,nextPostAt:0},midnight),null);
});

test('the randomized post delay persists until a new successful publication', () => {
  const state = {posts:[{timestamp:new Date(now).toISOString()}]};
  scheduleNextPost(state, () => 0.5);
  assert.equal(state.nextPostAt,now+90*60000);
  prepareQueue(state,now+65*60000,()=>0);
  assert.equal(state.nextPostAt,now+90*60000);
  assert.match(queueAvailability(state,now+65*60000),/next post due/);
  state.posts.push({timestamp:new Date(now+95*60000).toISOString()});
  prepareQueue(state,now+96*60000,()=>0);
  assert.equal(state.nextPostAt,now+155*60000);
});

test('daily queue plan has at most one promotional slot', () => {
  for (const value of [0, 0.5, 0.999]) {
    const plan = dayPlan(new Date(now), () => value, 1);
    assert.ok(plan.slots.length >= 6 && plan.slots.length <= 8);
    assert.equal(plan.promotions.length, 1);
    assert.ok(plan.slots.at(-1) < 1320);
  }
});

test('a held invalid draft does not discard other valid queue entries', () => {
  const batch = { posts: [
    { kind: 'everyday', text: 'My dog ate my reading list.', bookAsin: null },
    { kind: 'everyday', text: 'The grocery list has exactly one job and somehow stays on the kitchen counter.', bookAsin: null },
  ], replies: [] };
  const result = validateBatch(batch, brand, 2, [], false, false, true);
  assert.equal(result.posts[0].status, 'held-validation');
  assert.equal(result.posts[1].status, 'queued');
});
