import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { writerRequest, publicBook, callWriter, checkBookDraft, writeEngagement } from '../src/writer.mjs';

const brand = JSON.parse(readFileSync(new URL('../config/brand-2.json', import.meta.url)));
const book = brand.books[0];
function responses(values, calls) {
  return async (_url, options) => {
    calls.push(JSON.parse(options.body));
    const value = values.shift();
    if (value instanceof Response) return value;
    return Response.json({ choices: [{ message: { content: JSON.stringify(value) } }], usage: { cost: 0.0001 }, provider: 'Relace' });
  };
}

test('both writer routes are pinned and public facts omit endings', () => {
  const request = writerRequest([]);
  assert.equal(request.model, 'deepseek/deepseek-v4-flash-0731');
  assert.deepEqual(request.provider, { only: ['relace/fp4'], allow_fallbacks: false });
  assert.deepEqual(request.response_format, { type: 'json_object' });
  assert.equal(publicBook(book).ending, undefined);
  assert.ok(publicBook(book, true).ending.length);
});

test('an inaccurate cake claim is corrected and rechecked before acceptance', async () => {
  const calls = [];
  const fixed = `In my book ${book.title}, Milo tries a tiny bike and lands in a baker's cake. ${book.url}`;
  const result = await checkBookDraft(`In my book ${book.title}, Milo stole a cake. ${book.url}`, book, {
    allowLink: true,
    fetchImpl: responses([{ ok: true, issues: [] }, { text: fixed }, { ok: true, issues: [] }], calls),
  });
  assert.equal(result.text, fixed);
  assert.equal(result.factChecked, true);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(c => c.provider.only[0] === 'relace/fp4'));
});

test('spoilers that remain after one correction cycle are held', async () => {
  const calls = [];
  const result = await checkBookDraft('The keeper walks him home.', book, {
    fetchImpl: responses([{ ok: false, issues: ['Ending revealed'] }, { text: 'The keeper takes him back to the zoo.' }, { ok: false, issues: ['Still reveals ending'] }], calls),
  });
  assert.equal(result.factChecked, false);
  assert.equal(calls.length, 3);
  assert.ok(!calls[0].messages[1].content.includes('"ending"'));
});

test('invalid JSON and provider errors produce no draft and no retry loop', async () => {
  const calls = [];
  await assert.rejects(callWriter([], { fetchImpl: async () => Response.json({ choices: [{ message: { content: '{bad' } }] }) }), /invalid draft JSON/);
  await assert.rejects(callWriter([], { fetchImpl: responses([new Response('', { status: 402 })], calls) }), /HTTP 402/);
  assert.equal(calls.length, 1);
});

test('engagement retains exact writer text and records provenance', async () => {
  const calls = [], events = [];
  const text = "That unread pile wasn't asking for an update anyway.";
  const input = { candidates: [{ id: 'a', kind: 'outbound', root: 'https://www.threads.com/@x/post/root', target: 'https://www.threads.com/@x/post/target', context: 'Book collecting', comment: 'Bought two more books.' }] };
  const result = await writeEngagement(input, brand, {
    fetchImpl: responses([{ replies: [{ contextId: 'a', text, bookAsin: null }] }], calls),
    onUsage: async event => events.push(event),
  });
  assert.equal(result.drafts[0].text, text);
  assert.equal(result.drafts[0].model, 'deepseek/deepseek-v4-flash-0731');
  assert.equal(result.drafts[0].provider, 'relace/fp4');
  assert.equal(calls.length, 1);
  assert.equal(events[1].cost, 0.0001);
});

test('book recommendations include the approved link, receive a factual check and empty rounds use no model calls', async () => {
  const calls = [];
  const text = 'I wrote Oh, Moose! What Did You Do? Milo heads into town and gets into trouble on a tiny bike.';
  const result = await writeEngagement({ candidates: [{
    id: 'b', kind: 'reply', root: 'https://www.threads.com/@jake_west_real/post/root',
    target: 'https://www.threads.com/@reader/post/comment', context: 'Book recommendations', comment: 'Any funny animal picture books?',
  }] }, brand, {
    fetchImpl: responses([{ replies: [{ contextId: 'b', text, bookAsin: book.asin, recommendation: true }] }, { ok: true, issues: [] }], calls),
  });
  assert.equal(result.drafts[0].text, text + ' ' + book.url);
  assert.equal(JSON.parse(calls[1].messages[1].content).text, result.drafts[0].text);
  assert.equal(result.drafts[0].factChecked, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(await writeEngagement({ candidates: [] }, brand), { drafts: [], held: [] });
});

test('outbound audience filtering blocks moms-only roots and nested targets before drafting', async () => {
  const calls = [];
  const root = 'https://www.threads.com/@reader/post/root';
  const candidates = [
    { id: 'root', context: 'Moms, how do you handle bedtime?', comment: 'This is hard every night.' },
    { id: 'target', context: 'Picture books for bedtime', comment: 'Question for mums: What worked for you?' },
    { id: 'open', context: 'I’m a mom looking for books.', comment: 'Anyone have a favorite read-aloud?' },
  ].map(c => ({ ...c, kind: 'outbound', root, target: root + '/' + c.id }));
  const text = 'Rhyming books are fun when everyone starts guessing the next line.';
  const result = await writeEngagement({ candidates }, brand, {
    fetchImpl: responses([{ replies: [{ contextId: 'open', text, bookAsin: null }] }], calls),
  });
  assert.deepEqual(result.held.map(c => c.id), ['root', 'target']);
  assert.deepEqual(result.drafts.map(c => c.id), ['open']);
  assert.deepEqual(JSON.parse(calls[0].messages[1].content).candidates.map(c => c.id), ['open']);
});

test('outbound book pitches to general readers and repeated replies are held', async () => {
  const calls = [];
  const root = 'https://www.threads.com/@reader/post/root';
  const recent = ['The library hold always comes in right when all the others do.'];
  const candidates = [
    { id: 'pitch', comment: 'Anyone have a funny book recommendation?' },
    { id: 'repeat', comment: 'All my library holds just came in.' },
  ].map(c => ({ ...c, kind: 'outbound', context: 'General reading', root, target: root + '/' + c.id }));
  const result = await writeEngagement({ candidates, recent }, brand, {
    fetchImpl: responses([{ replies: [
      { contextId: 'pitch', text: 'I wrote Oh, Moose! What Did You Do? if you want a laugh.', bookAsin: book.asin },
      { contextId: 'repeat', text: recent[0], bookAsin: null },
    ] }], calls),
  });
  assert.deepEqual(result.drafts, []);
  assert.deepEqual(result.held.map(c => c.id), ['pitch', 'repeat']);
  assert.equal(calls.length, 1);
});
