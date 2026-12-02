import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const botUrl = new URL('../src/bot.mjs', import.meta.url).href;
const sourceBrand = JSON.parse(readFileSync(new URL('../config/brand-2.json', import.meta.url)));
const drafts = [
  'Sitting down is the fastest way to remember something you left in the kitchen.',
  'Picking a movie took so long that now it is bedtime.',
  'The washing machine finished an hour ago. The laundry is still waiting for its second appointment.',
  'Every grocery list should start with remember to bring this list.',
  'A bookshop visit is much easier to budget for before you walk inside.',
  'Which fictional town would you spend a weekend in?',
  'Meet Milo in Oh, Moose! What Did You Do? https://www.amazon.com/dp/B0HQT9JHYK',
];

function run(directory, scenario, recoveredText = '') {
  const script = `
    import {writeSync} from 'node:fs';
    const NativeDate = Date;
    globalThis.Date = class extends NativeDate {
      constructor(...args) { super(...(args.length ? args : ['2026-12-02T18:00:00Z'])); }
      static now() { return NativeDate.parse('2026-12-02T18:00:00Z'); }
    };
    Math.random = () => 0.5;
    globalThis.fetch = async (url, options = {}) => {
      url = String(url);
      let data;
      if (url.includes('openrouter.ai')) {
        writeSync(1, 'MODEL_CALL\\n');
        if (${JSON.stringify(scenario)} === 'rate') return Response.json({error:{code:429,message:'Capacity'}},{status:429});
        data = { choices:[{message:{content:JSON.stringify({posts:${JSON.stringify(drafts)}.map((text,i)=>({
          kind:i===6?'promotion':i===5?'question':i===4?'reading':'everyday',
          text,bookAsin:i===6?'B0HQT9JHYK':null
        })),replies:[]})}}],usage:{cost:0} };
      } else if (url.includes('/me?')) data = {id:'40439408935706092',username:'jake_west_real'};
      else if (url.includes('/40439408935706092/threads?')) data = {data:${JSON.stringify(recoveredText ? [{
        id:'published',text:recoveredText,timestamp:'2026-12-02T18:00:00Z',
        is_reply:false,permalink:'https://www.threads.com/@jake_west_real/post/verified',
      }] : [])}};
      else if (url.includes('/threads_publish')) {
        writeSync(1, 'PUBLISH_CALL\\n');
        if (${JSON.stringify(scenario)} === 'timeout') throw new Error('Response lost after write');
        data = {id:'published'};
      } else if (url.includes('/published?')) data = {
        id:'published',text:${JSON.stringify(drafts[3])},permalink:'https://www.threads.com/@jake_west_real/post/verified',
        timestamp:'2026-12-02T18:00:00Z'
      };
      else if (url.includes('/container?')) data = {status:'FINISHED'};
      else data = {id:'container'};
      return Response.json(data);
    };
    process.argv.push('--live');
    await import(${JSON.stringify(botUrl)});
  `;
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding:'utf8',
    env:{...process.env,BRAND_CONFIG:join(directory,'brand.json'),STATE_PATH:join(directory,'state.json'),
      BOT_ENABLED:'true',GITHUB_ACTIONS:'false',OPENROUTER_API_KEY:'test',THREADS_ACCESS_TOKEN:'test',
      THREADS_USER_ID:'40439408935706092'},
    // Run the real entry point, with only transport mocked.
  });
}

function setup() {
  const directory = mkdtempSync(join(tmpdir(), 'threads-queue-test-'));
  writeFileSync(join(directory,'brand.json'),JSON.stringify({...sourceBrand,publicationApproved:true}));
  writeFileSync(join(directory,'state.json'),JSON.stringify({version:1,posts:[],replies:[]}));
  return directory;
}

test('real publishing entry point uses one batch call and restart uses no extra calls', () => {
  const directory = setup();
  try {
    const result = run(directory,'success');
    assert.equal(result.status,0,result.stderr + result.stdout);
    assert.equal((result.stdout.match(/MODEL_CALL/g)||[]).length,1);
    assert.equal((result.stdout.match(/PUBLISH_CALL/g)||[]).length,1);
    const state = JSON.parse(readFileSync(join(directory,'state.json')));
    assert.equal(state.queue.posts.filter(p=>p.status==='published').length,1);
    assert.equal(state.posts[0].permalink,'https://www.threads.com/@jake_west_real/post/verified');
    const restart=run(directory,'success',state.posts[0].text);
    assert.equal(restart.status,0,restart.stderr);
    assert.ok(!restart.stdout.includes('MODEL_CALL'));
    assert.ok(!restart.stdout.includes('PUBLISH_CALL'));
  } finally { rmSync(directory,{recursive:true}); }
});

test('uncertain publish is recovered by reading the live post without submitting again', () => {
  const directory=setup();
  try {
    const first=run(directory,'timeout');
    assert.equal(first.status,1);
    const state=JSON.parse(readFileSync(join(directory,'state.json')));
    assert.ok(state.pending?.text);
    const recovered=run(directory,'success',state.pending.text);
    assert.equal(recovered.status,0,recovered.stderr);
    assert.ok(!recovered.stdout.includes('PUBLISH_CALL'));
    assert.ok(!recovered.stdout.includes('MODEL_CALL'));
    assert.equal(JSON.parse(readFileSync(join(directory,'state.json'))).pending,undefined);
  } finally { rmSync(directory,{recursive:true}); }
});

test('429 persists a backoff so scheduler polling does not regenerate immediately', () => {
  const directory=setup();
  try {
    assert.equal(run(directory,'rate').status,1);
    const next=run(directory,'success');
    assert.equal(next.status,0,next.stderr);
    assert.ok(!next.stdout.includes('MODEL_CALL'));
    assert.ok(!next.stdout.includes('PUBLISH_CALL'));
  } finally { rmSync(directory,{recursive:true}); }
});
