import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { MODEL, PROVIDER, validateBrand, validateDraft, eligibleReplies, buildRequest } from './core.mjs';
import { dayPlan, localMinute, similar } from './strategy.mjs';
import { needsTrendBatch, safeTrendTitles } from './trends.mjs';
import { batchRequest, validateBatch, livePosts, queueAvailability, dueDrafts, prepareQueue, scheduleNextPost, istDate, successfulToday, WRITER_MODEL, reference } from './queue.mjs';
import { callWriter, checkBookDraft, WRITER_PROVIDER } from './writer.mjs';

const live = process.argv.includes('--live');
const offline = process.argv.includes('--offline');
const exactTest = process.env.EXACT_TEST_TEXT;
const statePath = resolve(process.env.STATE_PATH || '.state/state.json');
const brand = JSON.parse(await readFile(resolve(process.env.BRAND_CONFIG || 'config/brand.json'), 'utf8'));
if (!exactTest) validateBrand(brand);
if (live && (process.env.BOT_ENABLED !== 'true' || offline)) throw new Error('Live mode requires BOT_ENABLED=true and no --offline flag.');
for (const key of exactTest ? ['THREADS_ACCESS_TOKEN', 'THREADS_USER_ID'] : offline ? ['OPENROUTER_API_KEY'] : ['OPENROUTER_API_KEY', 'THREADS_ACCESS_TOKEN']) {
  if (!process.env[key]) throw new Error(`Missing ${key}.`);
}
let state;
try { state = JSON.parse(await readFile(statePath, 'utf8')); }
catch (error) {
  if (error.code !== 'ENOENT' || live) throw error;
  state = { version: 1, posts: [], replies: [] };
}
if (state.version !== 1 || !Array.isArray(state.posts) || !Array.isArray(state.replies)) throw new Error('Invalid state file.');
if (state.pending && !brand.useDraftQueue) throw new Error('An earlier publish has an uncertain outcome. Resolve pending state using README before continuing.');

function git(...args) {
  return execFileSync('git', ['-C', dirname(statePath), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
async function checkpoint() {
  await mkdir(dirname(statePath), { recursive: true });
  await writeFile(`${statePath}.tmp`, `${JSON.stringify(state, null, 2)}\n`);
  await rename(`${statePath}.tmp`, statePath);
  if (process.env.GITHUB_ACTIONS === 'true') {
    git('add', 'state.json');
    if (git('diff', '--cached', '--name-only').trim()) {
      git('commit', '-m', 'Update bot publishing state');
      git('push', 'origin', `HEAD:${process.env.STATE_BRANCH || 'bot-state'}`);
    }
  }
}

async function request(url, options, service) {
  let response;
  try { response = await fetch(url, { ...options, signal: AbortSignal.timeout(60000) }); }
  catch { throw new Error(`${service} network error or timeout; writes are never retried automatically.`); }
  let data;
  try { data = await response.json(); } catch { throw new Error(`${service} returned invalid JSON (HTTP ${response.status}).`); }
  if (!response.ok || data.error) {
    // Never print upstream payloads: they may echo access tokens or comment contents.
    const code = data.error?.code;
    if (service === 'OpenRouter') {
      const message = String(data.error?.message || '').replace(/(?:sk-|Bearer\s)[A-Za-z0-9_\-.]+/g, '[redacted]').slice(0,300);
      console.log(`OpenRouter diagnostic: ${message}`);
    }
    throw new Error(`${service} HTTP ${response.status}${Number.isInteger(code) ? `; API code ${code}` : ''}. Check credentials, permissions, quota and provider availability.`);
  }
  return data;
}
async function threads(path, params = {}, method = 'GET') {
  const url = new URL(`https://graph.threads.net/v1.0/${path}`);
  const body = new URLSearchParams(params);
  const headers = { Authorization: `Bearer ${process.env.THREADS_ACCESS_TOKEN}` };
  if (method === 'GET') url.search = body.toString();
  else headers['Content-Type'] = 'application/x-www-form-urlencoded';
  return request(url, { method, headers, ...(method === 'POST' ? { body } : {}) }, 'Threads');
}
async function pages(path, params, maxPages = 3) {
  const items = [];
  let after;
  for (let page = 0; page < maxPages; page++) {
    const data = await threads(path, { ...params, ...(after ? { after } : {}) });
    items.push(...(data.data || []));
    after = data.paging?.cursors?.after;
    if (!data.paging?.next || !after) break;
  }
  return items;
}
async function draft(kind, context, recent) {
  if (live && brand.monthlyBudget && state.budget.spent + .01 > brand.monthlyBudget) throw new Error('Monthly AI budget reached');
  if (live && brand.monthlyBudget) { state.budget.spent += .01; await checkpoint(); }
  const data = await request('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, 'Content-Type': 'application/json', 'X-Title': 'Threads Auto' },
    body: JSON.stringify(buildRequest(kind, brand, context, recent)),
  }, 'OpenRouter');
  if (live && brand.monthlyBudget) {
    // Reserve a cent before every call; failures keep the reservation.
    const cost = Number(data.usage?.cost);
    if (Number.isFinite(cost) && cost >= 0) state.budget.spent += cost - .01;
    await checkpoint();
  }
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error('OpenRouter returned no draft.');
  let parsed;
  try { parsed = JSON.parse(content.trim().replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,'')); } catch { throw new Error('Model returned invalid JSON; nothing published.'); }
  if (data.usage) console.log(`AI tokens: input=${data.usage.prompt_tokens ?? '?'} output=${data.usage.completion_tokens ?? '?'}`);
  const text = validateDraft(parsed, kind, brand, recent);
  if (text && recent.some(p => similar(p.text, text))) throw new Error('Similar draft rejected');
  if (text && kind === 'post' && !isPromotion && (text.includes('amazon.com') || (brand.bookTitles || []).some(t=>text.includes(t)))) throw new Error('Promotion outside selected slot');
  if (text && brand.promotionUrls) for (const url of text.match(/https?:\/\/[^\s]+/g) || []) if (!brand.promotionUrls.includes(url.replace(/[).,!?]+$/,''))) throw new Error('Unapproved product link');
  return text;
}

let user;
let recentThreads = [];
if (!offline) {
  user = await threads('me', { fields: 'id,username' });
  if (!user.id || !user.username) throw new Error('Threads did not return an account ID and username.');
  if (brand.expectedUsername && user.username !== brand.expectedUsername) throw new Error('Unexpected Threads username.');
  if (process.env.THREADS_USER_ID && process.env.THREADS_USER_ID !== user.id) throw new Error('Threads token belongs to a different user.');
  if (state.userId && state.userId !== user.id) throw new Error('State belongs to a different Threads account.');
  state.userId = user.id;
  state.username = user.username;
  recentThreads = await pages(`${user.id}/threads`, { fields: 'id,text,timestamp,is_reply,permalink', limit: String(brand.useDraftQueue ? 100 : brand.recentPostsToScan) }, 1);
}
const now = Date.now();
const recentPosts = state.posts.filter(x => now - Date.parse(x.timestamp) < 86400000);
const recentReplies = state.replies.filter(x => now - Date.parse(x.timestamp) < 86400000);
const preview = [];
const month = new Date().toISOString().slice(0,7);
state.budget ||= { month, spent: 0 };
if (state.budget.month !== month) state.budget = { month, spent: 0 };
let selectedStyle = 'observation';
let selectedBook = null;
let isPromotion = false;

async function publish(text, targetId, publicComment = false) {
  const requiresTopic = !targetId && brand.useDraftQueue;
  const topicTag = requiresTopic && brand.topicTags?.[selectedStyle]?.trim();
  if (requiresTopic && !topicTag) throw new Error(`No Threads topic tag configured for post kind: ${selectedStyle}.`);
  const container = await threads(`${user.id}/threads`, {
    media_type: isPromotion && selectedBook?.coverUrl && !targetId ? 'IMAGE' : 'TEXT', text,
    ...(isPromotion && selectedBook?.coverUrl && !targetId ? { image_url: selectedBook.coverUrl, alt_text: selectedBook.title + ' book cover' } : {}),
    ...(targetId ? { reply_to_id: targetId } : {}),
    ...(topicTag ? { topic_tag: topicTag } : {}),
  }, 'POST');
  if (!container.id) throw new Error('Threads did not return a container ID.');
  // Persist remotely BEFORE publishing. If a publish times out, later runs stop
  // instead of sending a duplicate. Container creation alone does not publish.
  state.pending = { containerId: container.id, targetId: targetId || null, text, timestamp: new Date().toISOString(), style: selectedStyle, promotion: !targetId && isPromotion, book: selectedBook?.asin || null, ...(topicTag ? { requestedTopicTag: topicTag } : {}) };
  await checkpoint();
  let ready = false;
  for (let attempt = 0; attempt < 6; attempt++) {
    const status = await threads(container.id, { fields: 'status,error_message' });
    if (status.status === 'FINISHED') { ready = true; break; }
    if (['ERROR', 'EXPIRED'].includes(status.status)) throw new Error('Threads container failed. Resolve pending state.');
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  if (!ready) throw new Error('Container not ready. Resolve pending state.');
  const result = await threads(`${user.id}/threads_publish`, { creation_id: container.id }, 'POST');
  if (!result.id) throw new Error('Publish outcome uncertain. Resolve pending state.');
  state.pending.publishedId = result.id;
  await checkpoint();
  const verified = await threads(result.id, { fields: topicTag ? 'id,text,permalink,timestamp,topic_tag' : 'id,text,permalink,timestamp' });
  if (verified.text !== text || !verified.permalink) throw new Error('Published post verification incomplete; pending retained.');
  const entry = { id: result.id, text, permalink: verified.permalink, timestamp: verified.timestamp || new Date().toISOString(), style: selectedStyle, promotion: !targetId && isPromotion, book: selectedBook?.asin || null, ...(targetId ? { targetId, publicComment } : {}) };
  if (topicTag) {
    entry.requestedTopicTag = topicTag;
    if (verified.topic_tag) entry.topicTag = verified.topic_tag;
    console.log(`Threads topic tag: requested=${topicTag}; returned=${verified.topic_tag || '(none)'}`);
    if (!verified.topic_tag) console.warn('Threads published the post without confirming its topic tag. A second copy will not be sent.');
  }
  (targetId ? state.replies : state.posts).push(entry);
  if (brand.useDraftQueue && !targetId) scheduleNextPost(state);
  delete state.pending;
  // Keep recent data and a bounded deduplication history (about a month).
  state.posts = state.posts.slice(-3000);
  state.replies = state.replies.slice(-6000);
  await checkpoint();
  console.log(`Published ${targetId ? 'reply' : 'post'}: ${result.id}`);
}

console.log(`Mode=${live ? 'LIVE' : 'PREVIEW'} model=${brand.useDraftQueue ? WRITER_MODEL : MODEL} provider=${brand.useDraftQueue ? WRITER_PROVIDER : PROVIDER}`);
if (brand.useDraftQueue && exactTest) throw new Error('Queued account uses reviewed drafts. Exact-test publishing is disabled.');
if (exactTest) {
  if (!live || offline || !exactTest.trim() || [...exactTest].length > 500) throw new Error('Invalid exact test request');
  if (state.posts.some(p => p.text === exactTest)) throw new Error('This exact test was already published');
  await publish(exactTest);
  const post = state.posts.at(-1);
  const published = await threads(post.id, { fields: 'id,permalink,text' });
  console.log(JSON.stringify({ username: user.username, userId: user.id, ...published }));
  process.exit(0);
}
if (brand.useDraftQueue) {
  try {
    await runQueue();
  } catch (error) {
    console.error(`Queue run failed: ${error.message}`);
    process.exit(1);
  }
  process.exit(0);
}

async function runQueue() {
  console.log(`Queue model=${WRITER_MODEL}; GitHub owns posts; Hermes owns engagement.`);
  if (!offline) console.log(`Read-only account check: @${user.username}; recent live posts=${recentThreads.filter(p => !p.is_reply).length}; pending browser draft matches=${recentThreads.filter(p => p.text === 'The coffee is cold again.').length}`);
  if (process.argv.includes('--inspect')) {
    console.log(JSON.stringify({ username: user?.username, userId: user?.id,
      publicationApproved: brand.publicationApproved,
      posts: recentThreads.filter(p => !p.is_reply).map(p => ({ id: p.id, timestamp: p.timestamp, permalink: p.permalink })),
    }));
    return;
  }
  if (live && !brand.publicationApproved) {
    console.log('Content review is pending. Live publishing is disabled.');
    return;
  }
  if (state.blocked) throw new Error('Account is blocked; review required.');
  // A successful publish may have timed out before the final state commit.
  if (state.pending) {
    const pending = state.pending;
    const matches = recentThreads.filter(p => !p.is_reply && p.text === pending.text &&
      Date.parse(p.timestamp) >= Date.parse(pending.timestamp) - 60000);
    if (matches.length !== 1) throw new Error('Uncertain publish cannot be reconciled uniquely. Pending retained; no resubmission.');
    if (live) {
      const found = matches[0];
      if (!state.posts.some(p => p.id === found.id)) {
        const recovered = { ...found, promotion: !!pending.promotion, book: pending.book || null, style: pending.style || 'recovered' };
        if (pending.requestedTopicTag) {
          recovered.requestedTopicTag = pending.requestedTopicTag;
          const { topic_tag } = await threads(found.id, { fields: 'topic_tag' });
          if (topic_tag) recovered.topicTag = topic_tag;
          console.log(`Recovered Threads topic tag: requested=${pending.requestedTopicTag}; returned=${topic_tag || '(none)'}`);
        }
        state.posts.push(recovered);
      }
      for (const post of state.queue?.posts || []) if (post.text === pending.text) post.status = 'published';
      delete state.pending;
      scheduleNextPost(state);
      await checkpoint();
      console.log(`Recovered existing post: ${found.permalink}`);
    }
    return;
  }
  if (live) {
    // Import manual/Hermes posts so caps include actions from before migration.
    const visibleIds = new Set(recentThreads.map(p => p.id));
    const oldestVisible = Math.min(...recentThreads.map(p => Date.parse(p.timestamp)));
    for (const post of state.posts) {
      if (!post.deletedAt && !visibleIds.has(post.id) &&
          (recentThreads.length < 100 || Date.parse(post.timestamp) > oldestVisible)) {
        post.deletedAt = new Date(now).toISOString();
      }
    }
    for (const post of recentThreads.filter(p => !p.is_reply)) {
      if (!state.posts.some(p => p.id === post.id)) state.posts.push({
        ...post, promotion: brand.books.some(b => post.text?.includes(b.url) || post.text?.includes(b.asin)), source: 'live-sync',
      });
    }
    await checkpoint();
  }
  prepareQueue(state, now);
  if (live) await checkpoint();
  console.log(`Successful posts: IST today=${successfulToday(state.posts, now).length}/${state.dailyPlan.target}; rolling 24h=${livePosts(state.posts, now).length}/8; next eligible=${new Date(state.nextPostAt).toISOString()}.`);
  if (state.queue && (state.queue.model !== WRITER_MODEL || state.queue.provider !== WRITER_PROVIDER)) state.queue = null;
  const onUsage = async event => {
    if (event.attempt) state.aiCalls = (state.aiCalls || 0) + 1;
    else {
      state.writerUsage = [...(state.writerUsage || []), event].slice(-500);
      console.log('Writer usage: ' + JSON.stringify(event));
    }
    if (live) await checkpoint();
  };
  const waiting = live && queueAvailability(state, now);
  if (waiting) {
    console.log(`No post published: ${waiting}. No writer call used.`);
    return;
  }
  const eligible = state.queue?.posts.filter(post => post.status === 'queued') || [];
  const available = eligible.filter(post => post.kind !== 'promotion' || !livePosts(state.posts, now).some(p => p.promotion));
  if (!live || !available.length) {
    const count = live ? state.dailyPlan.target : 8;
    const promotionAllowed = !live || (!livePosts(state.posts, now).some(p => p.promotion) && !eligible.some(post => post.kind === 'promotion'));
    const context = { ...brand, bookRotation: state.bookRotation || 0 };
    const requestBody = batchRequest(context, count, [...state.posts, ...recentThreads], !live, promotionAllowed);
    if (live && state.aiRetryAfter && now < state.aiRetryAfter) {
      console.log(`No post published: writer backoff until ${new Date(state.aiRetryAfter).toISOString()}.`);
      return;
    }
    let batch;
    try {
      const parsed = await callWriter(requestBody.messages, { onUsage });
      batch = validateBatch(parsed, brand, count, [...state.posts, ...recentThreads], !live, promotionAllowed, live);
    } catch (error) {
      if (live) { state.aiRetryAfter = now + (error.retryAfterMs || 3600000); await checkpoint(); }
      throw error;
    }
    console.log('Batch generated using the shared DeepSeek writer.');
    if (!live) {
      await writeFile('preview.json', JSON.stringify({ ...batch, contexts: reference.reviewConversations, model: WRITER_MODEL, reviewRequired: true }, null, 2) + '\n');
      console.log('Review batch saved to preview.json.');
      return;
    }
    state.queue = { date: istDate(now), model: WRITER_MODEL, provider: WRITER_PROVIDER,
      posts: [...eligible, ...batch.posts.map(post => ({ ...post, id: `${now}-${post.id}`, createdAt: new Date(now).toISOString() }))] };
    state.aiRetryAfter = null;
    await checkpoint();
  }
  const existing = new Set([...state.posts, ...recentThreads].map(p => normalizeText(p.text)));
  let factCheckError;
  for (const post of dueDrafts(state.queue, state.queuePlan, now)) {
    if (post.kind === 'promotion' && livePosts(state.posts, now).some(p => p.promotion)) {
      console.log(`Draft ${post.id} deferred: rolling 24-hour promotion cap.`);
      continue;
    }
    selectedStyle = post.kind;
    isPromotion = post.kind === 'promotion';
    selectedBook = brand.books.find(b => b.asin === post.bookAsin) || null;
    if (isPromotion && post.bookCheck !== 'passed') {
      if (state.aiRetryAfter && now < state.aiRetryAfter) {
        console.log(`Draft ${post.id} deferred: writer backoff prevents fact-checking.`);
        continue;
      }
      let checked;
      try {
        checked = await checkBookDraft(post.text, selectedBook, { allowLink: true, onUsage });
      } catch (error) {
        factCheckError = error;
        state.aiRetryAfter = now + (error.retryAfterMs || 3600000);
        await checkpoint();
        console.log(`Draft ${post.id} deferred: ${error.message}`);
        continue;
      }
      try {
        if (checked.factChecked) {
          post.text = validateDraft({ action: 'publish', text: checked.text }, 'post', brand);
          post.bookCheck = 'passed';
        } else {
          post.status = 'held-fact-check';
          post.issues = checked.issues;
        }
      } catch (error) {
        post.status = 'held-fact-check';
        post.issues = [error.message];
      }
      await checkpoint();
      if (post.status === 'held-fact-check') {
        console.log(`Draft ${post.id} held after the book fact check.`);
        continue;
      }
    }
    if (existing.has(normalizeText(post.text))) {
      post.status = 'skipped-existing';
      await checkpoint();
      console.log(`Draft ${post.id} skipped: already in publishing history.`);
      continue;
    }
    const unavailable = queueAvailability(state, Date.now());
    if (unavailable) {
      console.log(`No post published: ${unavailable}.`);
      return;
    }
    await publish(post.text);
    post.status = 'published';
    if (isPromotion) state.bookRotation = (state.bookRotation || 0) + 1;
    await checkpoint();
    console.log(`Confirmed queued post: ${state.posts.at(-1).permalink}`);
    return;
  }
  if (factCheckError) throw factCheckError;
  console.log('No post published: no eligible draft is due.');
}

function normalizeText(text) {
  return String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
const isRegularPost = x => !x.is_reply && x.text !== 'hi how is your day today';
const newestPostTime = Math.max(0, ...state.posts.filter(isRegularPost).map(x => Date.parse(x.timestamp)),
  ...recentThreads.filter(isRegularPost).map(x => Date.parse(x.timestamp)));
const delayMinutes = brand.usSchedule ? 60 : state.nextPostDelayMinutes || brand.minimumPostMinutes;
async function trendContext() {
  if (!brand.trendBatches || offline) return [];
  const count=state.posts.filter(p=>p.text!=='hi how is your day today').length;
  if(needsTrendBatch(state.trendBatch,count,now)) {
    // Keep counters only; never save the upstream trend feed to public Git state.
    state.trendBatch={startCount:count,createdAt:now};
    if(live) await checkpoint();
    console.log('Starting a new three-post topic batch');
  }
  if(!process.env.THREADS_APP_ACCESS_TOKEN) {
    console.log('Trends unavailable: add THREADS_APP_ACCESS_TOKEN. Using evergreen topics.');
    return [];
  }
  try {
    // Trends change hourly. Fetch fresh titles before drafting instead of
    // retaining a stale feed across posts in the batch.
    const url=new URL('https://graph.threads.com/v1.0/trending_topics');
    url.searchParams.set('country_code','US');
    const data=await request(url,{headers:{Authorization:`Bearer ${process.env.THREADS_APP_ACCESS_TOKEN}`}},'Threads trends');
    const titles=safeTrendTitles(data.trends);
    if (!state.trendBatch.ideas && titles.length) {
      const ideas=await draft('analysis',{freshTrendTitles:titles,evergreenTopics:brand.topics},[]);
      if(ideas) state.trendBatch.ideas=ideas.split('\n').map(t=>t.trim()).filter(Boolean).slice(0,3);
      if(live) await checkpoint();
    }
    console.log(`Fresh relevant trends available: ${titles.length}`);
    return titles;
  } catch { console.log('Trend access unavailable; using evergreen topics.'); return []; }
}
const today = dayPlan(new Date(now));
if (!state.plan || state.plan.date !== today.date) state.plan = today;
if (brand.adaptive && !offline && now - (state.lastInsights || 0) > 7 * 86400000) {
  try {
    await threads(`${user.id}/threads_insights`, {metric:'views,likes,replies,clicks'});
    const samples=[];
    for (const p of state.posts.filter(p=>now-Date.parse(p.timestamp)>=86400000 && now-Date.parse(p.timestamp)<=8*86400000).slice(-40)) {
      const data=await threads(`${p.id}/insights`, {metric:'views,likes,replies,reposts,quotes'});
      const metrics=Object.fromEntries((data.data||[]).map(x=>[x.name,x.values?.[0]?.value||0]));
      samples.push({style:p.style||'observation', ageHours:Math.floor((now-Date.parse(p.timestamp))/3600000), ...metrics});
    }
    state.performance=samples; state.lastInsights=now;
    console.log('Insights available; weekly style statistics updated');
  } catch { console.log('Insights unavailable: requires threads_manage_insights; posting can continue'); }
}
const dueSlot = state.plan.slots.findIndex((minute,i)=>minute<=localMinute(new Date(now)) && !state.plan.completed.includes(i));
const styles=['short joke','reader observation','parent reading humor','playful question'];
selectedStyle=styles[Math.floor(Math.random()*styles.length)];
if (brand.adaptive && Math.random()>=.25 && state.performance?.length>=8) {
  const totals={};
  for(const p of state.performance.filter(p=>p.ageHours<=48)) { const t=totals[p.style] ||= {sum:0,n:0}; t.sum+=(p.replies*3+p.likes+p.reposts*2+p.quotes*2)/Math.max(1,p.views); t.n++; }
  const ranked=Object.entries(totals).filter(([,v])=>v.n>=2).sort((a,b)=>b[1].sum/b[1].n-a[1].sum/a[1].n);
  if(ranked.length) selectedStyle=ranked[0][0];
}
isPromotion=brand.usSchedule && state.plan.promotions.includes(dueSlot);
selectedBook=isPromotion ? brand.books[(state.bookRotation||0)%brand.books.length] : null;
if (recentPosts.length < brand.maxPostsPerDay && now - newestPostTime >= delayMinutes * 60000 && (!brand.usSchedule || (dueSlot>=0 && localMinute(new Date(now))<1320))) {
  const trendTitles=await trendContext();
  const batchIdea=trendTitles.length ? state.trendBatch?.ideas?.[(state.posts.filter(p=>p.text!=='hi how is your day today').length-(state.trendBatch?.startCount||0))%3] : null;
  if(batchIdea) selectedStyle=`${selectedStyle}. Optional batch idea: ${batchIdea}. Use it only if still relevant to the freshly checked titles`;
  const text = await draft('post', { utcDate: new Date().toISOString(), style:selectedStyle, promotion:isPromotion, selectedBook, trendTitles, performance:state.performance||[], instruction: isPromotion ? 'Softly promote only selectedBook with its approved URL; no price or invented story content.' : 'Original natural post. No book promotion or links. Optional fresh trend titles are inspiration only. Use general humor, never assert unverified news or facts. Evergreen topics are equally welcome.' }, [...state.posts.slice(-60), ...recentThreads]);
  if (text) {
    if (live) {
      state.nextPostDelayMinutes = brand.minimumPostMinutes + Math.floor(Math.random() * ((brand.maximumPostMinutes || brand.minimumPostMinutes) - brand.minimumPostMinutes + 1));
      if(brand.usSchedule) { state.plan.completed.push(dueSlot); if(isPromotion) state.bookRotation=(state.bookRotation||0)+1; }
      await publish(text);
    }
    else preview.push({ kind: 'post', text });
  } else console.log('Post skipped: the model did not find a draft worth publishing.');
} else console.log('Post skipped: spacing or daily cap.');
isPromotion=false;

let replyCount = 0;
let replyAttempts = 0;
for (const root of recentThreads.filter(x => !x.is_reply).slice(0, brand.recentPostsToScan)) {
  if (replyAttempts >= 5 || replyCount >= brand.maxRepliesPerRun || recentReplies.length + replyCount >= brand.maxRepliesPerDay) break;
  const conversation = await pages(`${root.id}/conversation`, { fields: 'id,text,username,timestamp', limit: '50' });
  for (const comment of eligibleReplies(conversation, state, user.id, now, brand.maxCommentAgeDays)) {
    if (replyAttempts >= 5 || replyCount >= brand.maxRepliesPerRun || recentReplies.length + replyCount >= brand.maxRepliesPerDay) break;
    replyAttempts++;
    const text = await draft('reply', { rootPost: root.text, comment: comment.text, conversation: conversation.slice(-20).map(x => ({ username: x.username, text: x.text })) }, state.replies.slice(-20));
    if (!text) continue;
    if (live) await publish(text, comment.id);
    else preview.push({ kind: 'reply', targetId: comment.id, text });
    replyCount++;
  }
}
if (!live) {
  await writeFile('preview.json', `${JSON.stringify(preview, null, 2)}\n`);
  console.log(`Saved ${preview.length} draft(s) to preview.json. Nothing published.`);
}
if (brand.publicComments && !offline) {
  try {
    const results=await pages('keyword_search', {q:brand.topics[Math.floor(Math.random()*brand.topics.length)], search_type:'RECENT', fields:'id,text,username,timestamp,is_reply', limit:'10'},1);
    console.log(`Public search returned ${results.filter(p=>p.username!==user.username).length} posts from other accounts (zero may mean missing public-search approval or no matches)`);
    let count=recentReplies.filter(p=>p.publicComment).length;
    for(const p of eligibleReplies(results,state,user.id,now,1).filter(p=>!p.is_reply).slice(0,2)) {
      if(count>=10 || recentReplies.length+replyCount>=brand.maxRepliesPerDay) break;
      const text=await draft('reply',{rootPost:p.text,comment:p.text,instruction:'Only respond if relevant to children books or family reading. Add a useful or funny original thought; never promote or link a book.'},state.replies.slice(-60));
      if(!text || /https?:\/\//.test(text)) continue;
      if(live) await publish(text,p.id,true); else console.log('Public comment draft:',text);
      count++;
    }
  } catch(error) { console.log('Public commenting unavailable or skipped:', error.message); }
}
if(live) await checkpoint();
