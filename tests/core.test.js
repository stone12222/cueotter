import test from 'node:test';
import assert from 'node:assert/strict';
import { parseScript, splitSentences, tokenize, Follower } from '../src/core.js';

test('TXT parsing: BOM, CRLF, named markers, plain markers, empty pages', () => {
  const script = parseScript('\uFEFF[slide: Intro]\r\nHello world.\r\n---\r\n---\r\nNext slide!\r\n[slide: End]\r\nThanks.\r\n---');
  assert.equal(script.slides.length, 3);
  assert.deepEqual(script.slides.map(s => s.title), ['Intro', 'Slide 02', 'End']);
  assert.equal(script.total, 5);
});

test('custom symbols must occupy their own line; text is never treated as HTML', () => {
  const script = parseScript('First >>> not a marker.\n>>>\n<script>alert("hello")</script>', '>>>');
  assert.equal(script.slides.length, 2);
  assert.ok(script.slides[1].sentences[0].text.includes('<script>'));
});

test('reject empty and oversized scripts', () => {
  for (const text of ['', '---\n[slide: Blank]\n... !!!', ' '.repeat(2_000_001)]) assert.throws(() => parseScript(text));
});

test('sentence boundaries: Chinese, English, decimals, abbreviations and closing quotes', () => {
  assert.deepEqual(splitSentences('Dr. Yao measured 1.408 GHz. “Is it faster?” 是的！下一句没有句号'), [
    'Dr. Yao measured 1.408 GHz.', '“Is it faster?”', '是的！', '下一句没有句号',
  ]);
  assert.deepEqual(splitSentences('Hello\nworld.\nNext line!'), ['Hello world.', 'Next line!']);
});

test('tokenization ignores punctuation and case, preserves original offsets', () => {
  const tokens = tokenize('Hello, 世界！ It’s café.');
  assert.deepEqual(tokens.map(t => t.key), ['hello', '世', '界', 'its', 'cafe']);
  for (const token of tokens) assert.equal('Hello, 世界！ It’s café.'.slice(token.start, token.end), token.text);
});

test('progress advances by recognized word, silence cannot advance it', () => {
  const f = new Follower(parseScript('Good morning everyone. This is our research.'));
  f.hear('good', { id: 1 }); assert.equal(f.cursor, 1); assert.equal(f.sentenceIndex, 0);
  f.hear('', { id: 1 }); assert.equal(f.cursor, 1);
  f.hear('good morning', { id: 1 }); assert.equal(f.cursor, 2);
  f.hear('good morning everyone', { id: 1, final: true }); assert.equal(f.sentenceIndex, 1); assert.equal(f.wordIndex, 0);
});

test('repeated interim and final events never double-count repeated words', () => {
  const f = new Follower(parseScript('Very very important. Another sentence follows.'));
  f.hear('very', { id: 1 }); assert.equal(f.cursor, 1);
  f.hear('very', { id: 1 }); assert.equal(f.cursor, 1);
  f.hear('very very', { id: 1 }); assert.equal(f.cursor, 2);
  f.hear('very very important', { id: 1, final: true }); assert.equal(f.cursor, 3);
  f.hear('very very important', { id: 1, final: true }); assert.equal(f.cursor, 3);
});

test('interim revisions never move backward or skip to an isolated future word', () => {
  const f = new Follower(parseScript('Today we study how neural networks learn representations. Next sentence.'));
  f.hear('representations', { id: 1 }); assert.equal(f.cursor, 0);
  f.hear('today we study', { id: 2 }); assert.equal(f.cursor, 3);
  f.hear('today we', { id: 2 }); assert.equal(f.cursor, 3);
  f.hear('unrelated background conversation', { id: 3, final: true }); assert.equal(f.cursor, 3);
});

test('filler words, repeated phrase and small omissions can recover alignment', () => {
  const f = new Follower(parseScript('We built a system that listens and follows your voice. Thank you.'));
  f.hear('um we built a system', { id: 1, final: true }); assert.equal(f.cursor, 4);
  f.hear('a system that listens follows your voice', { id: 2, final: true });
  assert.equal(f.sentenceIndex, 1); assert.equal(f.wordIndex, 0);
});

test('one utterance can cross a sentence boundary without losing trailing words', () => {
  const f = new Follower(parseScript('Hello everyone. Today we discuss science. The next topic.'));
  f.hear('hello everyone today we', { id: 1 });
  assert.equal(f.sentenceIndex, 1); assert.equal(f.wordIndex, 2);
  f.hear('hello everyone today we discuss science', { id: 1, final: true });
  assert.equal(f.sentenceIndex, 2); assert.equal(f.wordIndex, 0);
});

test('Chinese transcript word spacing does not change alignment', () => {
  const f = new Follower(parseScript('大家好，今天介绍我们的研究。请看下一页。'));
  f.hear('大家好 今天', { id: 1 }); assert.equal(f.cursor, 5);
  f.hear('大家好今天介绍我们的研究', { id: 1, final: true }); assert.equal(f.sentenceIndex, 1);
});

test('slide boundary waits for final confirmation, never consumes the next slide', () => {
  const f = new Follower(parseScript('Hello everyone.\n---\nNext slide.'));
  f.hear('hello everyone', { id: 1 }); assert.equal(f.slideComplete, false);
  f.hear('hello everyone next slide', { id: 1, final: true });
  assert.equal(f.slideComplete, true); assert.equal(f.slideIndex, 0);
  f.nextSlide(); assert.equal(f.cursor, 0); assert.equal(f.wordIndex, 0);
  f.hear('next slide', { id: 2, final: true }); assert.equal(f.complete, true); assert.equal(f.progress, 1);
});

test('click seek and sentence navigation reset utterance anchors', () => {
  const f = new Follower(parseScript('Hello everyone. Today is a good day.\n---\nSecond slide.'));
  f.hear('hello', { id: 1 });
  f.seek(0, 1, 2); assert.equal(f.sentenceIndex, 1); assert.equal(f.wordIndex, 2);
  f.hear('a good day', { id: 1, final: true }); assert.equal(f.slideComplete, true);
  f.nextSlide(); f.moveSentence(-1); assert.equal(f.slideIndex, 0); assert.equal(f.sentenceIndex, 1);
  f.moveWord(-100); assert.equal(f.cursor, 0);
  f.seek(-10, -10, -10); assert.equal(f.cursor, 0);
});

test('long utterances follow without a fixed-size transcript cutoff', () => {
  const words = Array.from({ length: 120 }, (_, i) => `word${i}`);
  const f = new Follower(parseScript(words.join(' ') + '.'));
  for (let i = 1; i <= words.length; i += 7) f.hear(words.slice(0, i).join(' '), { id: 1 });
  f.hear(words.join(' '), { id: 1, final: true });
  assert.equal(f.complete, true);
});

test('English substitutions recover from local context without guessing the missing word', () => {
  const f = new Follower(parseScript('Please slice the apple before lunch. Then serve dessert.'));
  f.hear('please slice the april', { id: 1, final: true });
  assert.equal(f.slide.units[f.cursor].text, 'apple');
  f.hear('before lunch', { id: 2, final: true });
  assert.equal(f.slide.units[f.cursor].text, 'Then');
});

test('a wrong last word can recover when the speaker continues into the next sentence', () => {
  const f = new Follower(parseScript('Please slice the apple. Bring fresh water.'));
  f.hear('please slice the april', { id: 1, final: true });
  f.hear('bring fresh', { id: 2, final: true });
  assert.equal(f.slide.units[f.cursor].text, 'water');
});

test('repeated word in a new audio segment advances exactly once', () => {
  const f = new Follower(parseScript('Say go go now.'));
  f.hear('say go', { id: 1, final: true });
  f.hear('go', { id: 2, final: true });
  f.hear('go', { id: 2, final: true });
  assert.equal(f.slide.units[f.cursor].text, 'now');
});

test('overheard distant sentence and isolated nearby future word cannot turn a slide', () => {
  const f = new Follower(parseScript('We test clocks before lunch. Later we describe a different approach.\n---\nNext.'));
  f.hear('later we describe a different approach', { id: 1, final: true });
  assert.equal(f.cursor, 0);
  f.hear('test', { id: 2, final: true });
  assert.equal(f.cursor, 0);
});

test('Mac plain text with smart punctuation, CR line endings, slide markers and English labels', () => {
  const script = parseScript('\uFEFF[slide: Opening]\rDr. Lee chose option A. “It’s ready!”\r---\rTry group B. Then stop.');
  assert.deepEqual(script.slides.map(s => s.sentences.map(line => line.text)), [
    ['Dr. Lee chose option A.', '“It’s ready!”'], ['Try group B.', 'Then stop.'],
  ]);
});

test('two later words finalized separately recover from a substituted Apple', () => {
  const f = new Follower(parseScript('Apple tastes delicious today.'));
  for (const [i, word] of ['April', 'tastes', 'delicious'].entries()) {
    f.hear(word, { id: i, final: true });
    assert.equal(f.cursor, i === 2 ? 3 : 0);
  }
});

test('a spoken aside followed by a nearby exact phrase can return to the script', () => {
  const f = new Follower(parseScript('Apple tastes delicious today.'));
  f.hear('excuse me while somebody adjusts that microphone tastes delicious', { final: true });
  assert.equal(f.cursor, 3);
});

test('manual reposition discards unmatched words from before the correction', () => {
  const f = new Follower(parseScript('Apple tastes delicious today.'));
  f.hear('tastes', { id: 1, final: true });
  f.seek(0);
  f.hear('delicious', { id: 2, final: true });
  assert.equal(f.cursor, 0);
});

test('three exact words recover later in the current sentence after several ASR errors', () => {
 const f = new Follower(parseScript('We compare memory latency and clocks before lunch to finish. Later we describe a different approach.'));
 f.hear('we compare', { id: 1, final: true });
 f.hear('clocks before lunch to finish', { id: 2, final: true });
 assert.equal(f.sentenceIndex, 1);
});
test('recovery cannot leap to a phrase in a later sentence', () => {
 const f = new Follower(parseScript('We compare memory latency and clocks before lunch to finish. Later we describe a different approach.'));
 f.hear('later we describe a different approach', { final: true });
 assert.equal(f.cursor, 0);
});
