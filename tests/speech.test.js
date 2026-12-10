import test from 'node:test';
import assert from 'node:assert/strict';
import { SpeechService } from '../src/speech.js';

function harness() {
  const instances = [], pending = new Map(), states = [], errors = [], results = [];
  let id = 0;
  class Recognition {
    constructor() { instances.push(this); }
    start() { this.started = true; }
    abort() { this.aborted = true; }
  }
  const speech = new SpeechService({ Recognition,
    onState: s => states.push(s), onError: e => errors.push(e), onHypothesis: (...r) => results.push(r),
    schedule: (fn, delay) => { pending.set(++id, { fn, delay }); return id; }, cancel: key => pending.delete(key),
  });
  const flush = () => { const queue = [...pending.values()]; pending.clear(); queue.forEach(t => t.fn()); };
  return { speech, instances, pending, states, errors, results, flush };
}

test('recognizer requests continuous and interim results with the selected language', () => {
  const h = harness(); h.speech.start('zh-CN');
  const r = h.instances[0];
  assert.equal(r.lang, 'zh-CN'); assert.equal(r.continuous, true); assert.equal(r.interimResults, true);
  r.onstart(); assert.equal(h.states.at(-1), 'listening'); assert.equal(h.pending.size, 0);
});

test('recognizer preserves result identity for interim updates and separates epochs', () => {
  const h = harness(); h.speech.start('en-US'); let r = h.instances[0]; r.onstart();
  const result = [{ transcript: 'hello' }]; result.isFinal = false;
  r.onresult({ resultIndex: 0, results: [result] });
  result[0].transcript = 'hello everyone'; result.isFinal = true;
  r.onresult({ resultIndex: 0, results: [result] });
  assert.equal(h.results[0][1].id, h.results[1][1].id);
  r.onend(); h.flush(); r = h.instances[1]; r.onstart();
  r.onresult({ resultIndex: 0, results: [result] });
  assert.notEqual(h.results[1][1].id, h.results[2][1].id);
});

test('intentional pause aborts audio and stale callbacks cannot restart recognition', () => {
  const h = harness(); h.speech.start('en-US'); const r = h.instances[0]; const staleEnd = r.onend; const staleResult = r.onresult;
  h.speech.stop(); staleEnd(); staleResult({ resultIndex: 0, results: [[{ transcript: 'ignored' }]] }); h.flush();
  assert.equal(r.aborted, true); assert.equal(h.instances.length, 1); assert.equal(h.results.length, 0); assert.equal(h.pending.size, 0);
});

test('silence reconnects without losing control; pending reconnect is cancelled on pause', () => {
  const h = harness(); h.speech.start('en-US'); const r = h.instances[0]; r.onstart();
  r.onerror({ error: 'no-speech' }); r.onend(); assert.equal(h.states.at(-1), 'reconnecting');
  h.speech.stop(); h.flush(); assert.equal(h.instances.length, 1); assert.equal(h.errors.length, 0);
});

test('permission and unavailable microphone fail promptly without retry loops', () => {
  for (const code of ['not-allowed', 'audio-capture', 'service-not-allowed', 'language-not-supported']) {
    const h = harness(); h.speech.start('en-US'); h.instances[0].onerror({ error: code }); h.flush();
    assert.equal(h.speech.active, false); assert.equal(h.errors.length, 1); assert.equal(h.instances.length, 1);
  }
});

test('network errors retry at most three times and surface an actionable message', () => {
  const h = harness(); h.speech.start('en-US');
  for (let i = 0; i < 3; i++) {
    const r = h.instances[i]; r.onstart(); r.onerror({ error: 'network' }); r.onend(); h.flush();
  }
  assert.equal(h.instances.length, 3); assert.equal(h.errors.length, 1); assert.match(h.errors[0], /网络/);
});

test('unresponsive startup times out; missing browser API fails clearly', () => {
  const h = harness(); h.speech.start('en-US'); h.flush();
  assert.equal(h.speech.active, false); assert.match(h.errors[0], /没有响应/);
  const errors = []; const speech = new SpeechService({ onError: e => errors.push(e) }); speech.start('en-US');
  assert.match(errors[0], /浏览器/);
});
