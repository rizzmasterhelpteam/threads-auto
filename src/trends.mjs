// Batch boundaries count successful root posts, not replies or failed attempts.
export function needsTrendBatch(batch, postCount, now) {
  return !batch || postCount - batch.startCount >= 3 || now - batch.createdAt >= 86400000;
}
export function safeTrendTitles(trends) {
  const relevant=/\b(book|reading|coffee|food|pet|cat|dog|weekend|holiday|spring|summer|autumn|winter|movie|music|gaming|game|lifestyle|humor|comedy)\b/i;
  const sensitive=/\b(death|died|war|attack|shooting|disaster|election|president|politic|scandal|disease|crash|victim|tragedy)\b/i;
  return (Array.isArray(trends)?trends:[]).filter(t=>typeof t.title==='string' && t.title.length<=120 && relevant.test(t.title) && !sensitive.test(`${t.title} ${t.description||''}`)).map(t=>t.title).slice(0,8);
}
