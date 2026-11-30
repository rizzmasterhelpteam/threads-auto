import test from 'node:test';
import assert from 'node:assert/strict';
import {dayPlan,localMinute,similar} from '../src/strategy.mjs';
test('US daily plan has 6-8 bounded slots and two promotions',()=>{
 for(const r of [0,.5,.999]) {
  const p=dayPlan(new Date('2026-11-30T16:00:00Z'),()=>r);
  assert.ok(p.slots.length>=6&&p.slots.length<=8);
  assert.ok(p.slots.at(-1)<1320);
  for(let i=1;i<p.slots.length;i++) assert.ok(p.slots[i]-p.slots[i-1]>=60&&p.slots[i]-p.slots[i-1]<=120);
  assert.equal(p.promotions.length,2);
 }
});
test('Eastern daylight saving and near duplicate detection',()=>{
 assert.equal(localMinute(new Date('2026-07-01T12:00:00Z')),480);
 assert.equal(localMinute(new Date('2026-12-01T13:00:00Z')),480);
 assert.ok(similar('Reading books with kids is wonderful!','Reading books with kids is wonderful.'));
 assert.ok(!similar('Reading before bed','Dinosaurs stole the controller'));
});
