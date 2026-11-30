import test from 'node:test';
import assert from 'node:assert/strict';
import {needsTrendBatch,safeTrendTitles} from '../src/trends.mjs';
test('refresh batch after three successful posts or a day',()=>{
 const b={startCount:4,createdAt:1000};
 assert.ok(needsTrendBatch(null,4,1000));
 assert.equal(needsTrendBatch(b,6,2000),false);
 assert.ok(needsTrendBatch(b,7,2000));
 assert.ok(needsTrendBatch(b,4,86401000));
});
test('reject unrelated and sensitive trends',()=>{
 assert.deepEqual(safeTrendTitles([{title:'Coffee weekend'},{title:'Coffee shop shooting'},{title:'Election results'},{title:'Books',description:'victims of attack'}]),['Coffee weekend']);
 assert.deepEqual(safeTrendTitles(null),[]);
});
