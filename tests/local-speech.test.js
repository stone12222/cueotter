import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeWav, resample, LocalSpeechService } from '../src/local-speech.js';

test('WAV encoder creates valid 16kHz mono PCM and clips samples', () => {
  const view = new DataView(encodeWav(new Float32Array([-2, 0, 2])));
  assert.equal(view.byteLength, 50); assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint16(22, true), 1); assert.equal(view.getUint32(40, true), 6);
  assert.deepEqual([0, 1, 2].map(i => view.getInt16(44 + i * 2, true)), [-32768, 0, 32767]);
});

test('48kHz microphone input resamples to the model rate', () => {
  const input = Float32Array.from({ length: 4800 }, (_, i) => Math.sin(i / 20));
  const output = resample(input, 48000);
  assert.equal(output.length, 1600);
  assert.equal(output[500], input[1500]);
});

test('silence does not produce recognition requests; speech followed by silence finalizes', () => {
  const service = new LocalSpeechService(); service.active = true; service.jobs = [];
  service.utterance = service.newUtterance();
  const jobs = []; service.enqueue = (utterance, final) => jobs.push({ id: utterance.id, final });
  for (let i = 0; i < 20; i++) service.consume(new Float32Array(2048));
  assert.equal(jobs.length, 0);
  service.consume(new Float32Array(2048).fill(0.1));
  for (let i = 0; i < 6; i++) service.consume(new Float32Array(2048));
  assert.equal(jobs.filter(job => job.final).length, 1);
  assert.notEqual(service.utterance.id, jobs.at(-1).id);
});

test('permission granted after pause cannot leave a microphone stream running', async () => {
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalWindow = globalThis.window;
  let resolveStream;
  const pending = new Promise(resolve => { resolveStream = resolve; });
  let stopped = false;
  class AudioContext { resume() { return Promise.resolve(); } close() { return Promise.resolve(); } }
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: () => pending } } });
  globalThis.window = { AudioContext };
  try {
    const service = new LocalSpeechService(); const start = service.start('en-US');
    await Promise.resolve();
    service.stop(); resolveStream({ getTracks: () => [{ stop: () => { stopped = true; } }] });
    await start;
    assert.equal(stopped, true); assert.equal(service.active, false); assert.equal(service.stream, null);
  } finally {
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    else delete globalThis.navigator;
    globalThis.window = originalWindow;
  }
});

test('a late local transcript after manual advancement cannot move the new sentence', async () => {
  const original = globalThis.fetch;
  let reply;
  globalThis.fetch = () => new Promise(resolve => { reply = resolve; });
  const results = [];
  const service = new LocalSpeechService({ onHypothesis: text => results.push(text) });
  try {
    service.active = true;
    service.jobs = [{ id: 'old', samples: new Float32Array(16000), final: true }];
    const pending = service.pump();
    service.resetPosition(true);
    reply({ ok: true, json: async () => ({ text: 'old sentence' }) });
    await pending;
    assert.deepEqual(results, []);
    assert.equal(service.busy, false);
    assert.equal(service.active, true);
    assert.equal(service.muted, true);
  } finally {
    globalThis.fetch = original;
    service.stop();
  }
});

test('stopping speech at a rolling window boundary still confirms the final word', () => {
 const service=new LocalSpeechService();
 service.active=true; service.jobs=[]; service.utterance=service.newUtterance();
 const jobs=[]; service.enqueue=(utterance,final)=>jobs.push({id:utterance.id,final});
 for(let i=0;i<94;i++)service.consume(new Float32Array(1024).fill(0.1));
 const boundary=jobs.at(-1);
 assert.equal(boundary.final,false);
 for(let i=0;i<6;i++)service.consume(new Float32Array(1024));
 assert.equal(jobs.at(-1).id,boundary.id);
 assert.equal(jobs.at(-1).final,true);
 const count=jobs.length;
 for(let i=0;i<20;i++)service.consume(new Float32Array(1024));
 assert.equal(jobs.length,count);
 service.stop();
});

test('vocabulary includes title-case names, Chinese names and explicit pronunciations within limit', () => {
 const service=new LocalSpeechService();
 service.setVocabulary('My name is 李瑶 and I work with Nguyen on AM+Compass.', ['李瑶','Li Yao','Lee Yao']);
 for(const term of ['李瑶','Li Yao','Lee Yao','Nguyen','AM+Compass']) assert.ok(service.vocabulary.includes(term),term);
 service.setVocabulary('Next sentence.');
 assert.ok(!service.vocabulary.includes('李瑶'));
 service.setVocabulary('Example.',Array(100).fill('Name'.repeat(50)));
 assert.ok(service.vocabulary.length<=700);
});
