export function dayPlan(now, random = Math.random, promotionCount = 2) {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year:'numeric', month:'2-digit', day:'2-digit' }).format(now);
  const count = 6 + Math.floor(random() * 3);
  const slots = [480 + Math.floor(random() * 30)];
  while (slots.length < count) {
    const maximum=Math.min(120, 1319-slots.at(-1)-60*(count-slots.length-1));
    slots.push(slots.at(-1)+60+Math.floor(random()*(maximum-59)));
  }
  return { date, slots, promotions: promotionCount === 1 ? [2] : [2, count - 1], completed: [] };
}
export function localMinute(now) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone:'America/New_York', hour:'2-digit', minute:'2-digit', hourCycle:'h23' }).format(now).split(':').map(Number);
  return parts[0] * 60 + parts[1];
}
export function similar(a,b) {
  const words = s => new Set(s.toLowerCase().replace(/https?:\/\/\S+/g,'').match(/[a-z0-9]+/g) || []);
  const x=words(a), y=words(b); const common=[...x].filter(w=>y.has(w)).length;
  return x.size && y.size && common / (x.size+y.size-common) > .7;
}
