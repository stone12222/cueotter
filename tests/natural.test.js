import test from 'node:test';
import assert from 'node:assert/strict';
import { Follower, parseScript } from '../src/core.js';
const follow = text => new Follower(parseScript(text), {natural:true});

test('filler, rephrased verbs and delay/latency retain the script position', () => {
 const f=follow('GIST uses a fixed latency. Next we compare memory traffic.');
 f.hear('so with GIST we basically just use a fixed delay', {id:1,final:true});
 assert.equal(f.sentenceIndex,1);
});
test('reordered key phrases can finish the current sentence', () => {
 const f=follow('The memory latency in GIST is fixed. Next we compare traffic.');
 f.hear('for GIST the delay in memory is basically fixed', {id:1,final:true});
 assert.equal(f.sentenceIndex,1);
});
test('a paraphrased sentence ending can rejoin the next sentence after evidence', () => {
 const f=follow('GIST uses a fixed memory latency for each request. AM acknowledges writes at the fabric interface.');
 f.hear('so gist just uses a fixed delay in memory', {id:1,final:true});
 assert.equal(f.sentenceIndex,0);
 f.hear('in am writes get acknowledged right at the fabric interface', {id:2,final:true});
 assert.equal(f.complete,true);
});
test('a future sentence alone cannot skip an unread current sentence', () => {
 const f=follow('GIST uses a fixed memory latency for each request. AM acknowledges writes at the fabric interface.');
 f.hear('am acknowledges writes at the fabric interface', {id:1,final:true});
 assert.equal(f.cursor,0);
});
test('a sentence two ahead cannot skip over the next sentence', () => {
 const f=follow('GIST uses a fixed memory latency for each request. We compare bandwidth values across platforms. AM acknowledges writes at the fabric interface.');
 f.hear('gist basically uses a fixed delay in memory', {id:1,final:true});
 const cursor=f.cursor;
 f.hear('am acknowledges writes at the fabric interface', {id:2,final:true});
 assert.equal(f.cursor,cursor);
});
test('topic words without sufficient overlap hold position', () => {
 const f=follow('We compare memory latency across the platforms using measurements from synthetic kernels.');
 f.hear('well yes so the platforms you know the platforms', {id:1,final:true});
 assert.equal(f.cursor,0);
});
test('interim and duplicate final hypotheses cannot turn slides twice', () => {
 const f=follow('GIST uses a fixed memory latency.\n---\nWe compare bandwidth measurements.');
 f.hear('gist has a fixed memory delay', {id:1});
 assert.equal(f.slideComplete,false);
 f.hear('gist has a fixed memory delay', {id:1,final:true});
 assert.equal(f.slideComplete,true);
 assert.equal(f.slideIndex,0);
});
test('audio from a preceding sentence cannot complete the next one again', () => {
 const f=follow('GIST uses a fixed memory latency. Memory latency changes with load in Compass.');
 f.hear('gist uses a fixed memory delay', {id:1});
 f.hear('gist uses a fixed memory delay', {id:1,final:true});
 assert.equal(f.sentenceIndex,1);
 const cursor=f.cursor;
 f.hear('gist uses a fixed memory delay', {id:1,final:true});
 assert.equal(f.cursor,cursor);
});
test('manual positioning clears conversational evidence', () => {
 const f=follow('GIST uses a fixed memory latency for each request. AM acknowledges writes at the fabric interface.');
 f.hear('gist uses fixed memory delay', {id:1,final:true});
 f.seek(0);
 f.hear('am acknowledges writes at the fabric interface', {id:2,final:true});
 assert.equal(f.cursor,0);
});
test('literal mode preserves the original conservative alignment', () => {
 const f=new Follower(parseScript('GIST uses a fixed memory latency for each request.'));
 f.hear('for gist the delay in memory is basically fixed', {id:1,final:true});
 assert.equal(f.complete,false);
});
test('pause confirms accumulated keyword evidence after a clipped overlapping final chunk', () => {
 const f=follow('AM acknowledges writes at the fabric interface.');
 f.hear('am rides get acknowledged right at the fabric interface', {id:1});
 assert.equal(f.slideComplete,false);
 f.hear('click interphase', {id:2,final:true});
 assert.equal(f.complete,true);
});
test('a silent final chunk can confirm a conversational sentence but silence alone cannot advance', () => {
 const f=follow('GIST uses a fixed memory latency.');
 f.hear('', {id:0,final:true});
 assert.equal(f.cursor,0);
 f.hear('for gist memory has fixed delay', {id:1});
 f.hear('', {id:2,final:true});
 assert.equal(f.complete,true);
});

test('one spoken Apple phrase cannot stand for all three occurrences', () => {
 const f=follow('Apple is fast, Apple is fast, Apple is fast.');
 f.hear('apple is fast', {id:1,final:true});
 assert.equal(f.cursor,3);
 assert.equal(f.complete,false);
});
test('growing and revised ASR results count each repeated phrase once', () => {
 const f=follow('Apple is fast, Apple is fast, Apple is fast.');
 for(let i=0;i<5;i++)f.hear('apple is fast', {id:1});
 assert.equal(f.cursor,3);
 f.hear('apple is fast apple is fast', {id:1});
 assert.equal(f.cursor,6);
 f.hear('apple is fast', {id:1});
 assert.equal(f.cursor,6);
 f.hear('apple is fast apple is fast apple is fast', {id:1,final:true});
 assert.equal(f.complete,true);
});
test('one earlier Apple and memory do not match the last Apple and memory', () => {
 const f=follow('Apple uses memory, then Apple compares memory, and Apple improves memory.');
 f.hear('apple uses memory', {id:1,final:true});
 assert.equal(f.cursor,3);
 assert.equal(f.complete,false);
});
test('new finalized phrases progress to the second and third occurrences in sequence', () => {
 const f=follow('Apple is fast, Apple is fast, Apple is fast.');
 for(let i=1;i<=3;i++) {
  f.hear('apple is fast',{id:i,final:true});
  assert.equal(f.cursor,i*3);
 }
});
test('pausing after the first repeated clause cannot confirm its later occurrences', () => {
 const f=follow('Apple is fast, Apple is fast, Apple is fast.');
 f.hear('apple is fast', {id:1});
 f.hear('', {id:2,final:true});
 assert.equal(f.cursor,3);
 assert.equal(f.complete,false);
});
test('identical adjacent sentences do not reuse one cumulative ASR result', () => {
 const f=follow('Apple is fast. Apple is fast. Apple is fast.');
 f.hear('apple is fast', {id:1});
 assert.equal(f.sentenceIndex,1);
 for(let i=0;i<4;i++)f.hear('apple is fast',{id:1});
 assert.equal(f.sentenceIndex,1);
 f.hear('apple is fast',{id:1,final:true});
 assert.equal(f.sentenceIndex,1);
 f.hear('apple is fast',{id:2,final:true});
 assert.equal(f.sentenceIndex,2);
 assert.equal(f.complete,false);
});
test('repeated short sentences with only discourse words do not reuse consumed audio', () => {
 for(const natural of [false,true]) {
  const f=new Follower(parseScript('We look now. We look now. We look now.'),{natural});
  f.hear('we look now',{id:1});
  f.hear('we look now',{id:1});
  assert.equal(f.sentenceIndex,1);
  f.hear('we look now',{id:1,final:true});
  assert.equal(f.sentenceIndex,1);
 }
});
test('ASR insertion and removal in a consumed prefix cannot replay the next sentence', () => {
 for(const natural of [false,true]) {
  const f=new Follower(parseScript('Apple is fast. Apple is fast. Apple is fast.'),{natural});
  f.hear('apple is fast',{id:1});
  f.hear('well actually so apple is fast',{id:1});
  assert.equal(f.sentenceIndex,1);
  f.hear('apple is fast',{id:1});
  assert.equal(f.sentenceIndex,1);
  f.hear('well actually so apple is fast apple is fast',{id:1});
  assert.equal(f.sentenceIndex,2);
  f.hear('apple is fast apple is fast',{id:1,final:true});
  assert.equal(f.sentenceIndex,2);
  assert.equal(f.complete,false);
 }
});
