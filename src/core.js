import { matchingUnits } from './spoken.js';
import { sentenceEvidence, naturalProgress, nextSentenceProgress } from './natural.js';
// Matching uses Chinese characters and English words, independently of punctuation.
const UNIT_PATTERN = /\p{Script=Han}|\d+(?:,\d{3})*(?:\.\d+)?(?:[kKmMbB]|['’]s)?|[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*(?:\+\+)?|%/gu;
const COMMON = new Set('a an the is are am be to of and or in on at it this that we i you my our for with'.split(' '));

export function normalize(word) {
  return word.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[’']/g, '').toLocaleLowerCase();
}

export function tokenize(text) {
  return [...text.matchAll(UNIT_PATTERN)].map(match => ({
    text: match[0], key: normalize(match[0]), start: match.index, end: match.index + match[0].length,
  }));
}

export function splitSentences(text) {
  const clean = text.replace(/\s+/g, ' ').trim();
  const sentences = [];
  let start = 0;
  for (let i = 0; i < clean.length; i++) {
    const char = clean[i];
    if (!'.!?。！？'.includes(char)) continue;
    if (char === '.') {
      if (/\d/.test(clean[i - 1] || '') && /\d/.test(clean[i + 1] || '')) continue;
      // Dots inside domains, acronyms and common honorifics are not sentence ends.
      if (/[\p{L}\p{N}]/u.test(clean[i + 1] || '')) continue;
      const previous = clean.slice(start, i + 1).match(/([\p{L}.]+)\.$/u)?.[1] || '';
      if (/^(Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e)$/i.test(previous)) continue;
      const nextWord = clean.slice(i + 1).trimStart().match(/^([A-Za-z]+)/)?.[1] || '';
      const initial = /^[A-Z]$/.test(previous);
      const endsLabel = /\b(?:plan|option|group|case|version|point|grade|step|type|part|variable|letter|vitamin)\s+[A-Z]\.$/i.test(clean.slice(Math.max(start, i - 18), i + 1));
      if (initial && /^[A-Z]/.test(nextWord) && !endsLabel) continue;
      if (/^(?:[A-Za-z]\.)+[A-Za-z]$/.test(previous) && /^[a-z]/.test(nextWord)) continue;
    }
    while (i + 1 < clean.length && /[.!?。！？”’"'）)\]]/.test(clean[i + 1])) i++;
    const sentence = clean.slice(start, i + 1).trim();
    if (tokenize(sentence).length) sentences.push(sentence);
    start = i + 1;
  }
  const tail = clean.slice(start).trim();
  if (tokenize(tail).length) sentences.push(tail);
  return sentences;
}

export function parsePronunciations(source = '') {
  if (typeof source !== 'string' || source.length > 8000) throw new Error('人名与术语读法请控制在 8000 字符以内。');
  const aliases = new Map();
  for (const line of source.split(/\r?\n/).map(line => line.trim()).filter(Boolean)) {
    const parts = line.split('=');
    if (parts.length !== 2) throw new Error('读法格式：稿中写法 = 读法 | 常见误识别，每行一条。');
    const label = parts[0].trim();
    const canonicalWords = tokenize(label).map(unit => unit.key);
    const key = `term:${canonicalWords.join('_')}`;
    const forms = [label, ...parts[1].split('|').map(form => form.trim())];
    if (!canonicalWords.length || forms.some(form => !tokenize(form).length)) throw new Error('读法的两边都需要填写文字。');
    for (const form of forms) {
      const words = tokenize(form).map(unit => unit.key);
      const signature = JSON.stringify(words);
      if (aliases.has(signature) && aliases.get(signature).key !== key) throw new Error(`「${form}」对应了多个词，请为不同人名使用不同读法。`);
      aliases.set(signature, { words, key, label, canonicalWords });
    }
  }
  if (aliases.size > 200) throw new Error('人名与术语读法过多，请控制在 200 种写法以内。');
  return [...aliases.values()].sort((a, b) => b.words.length - a.words.length);
}

export function parseScript(source, customMarker = '', pronunciationText = '') {
  const pronunciations = parsePronunciations(pronunciationText);
  if (typeof source !== 'string') throw new Error('稿子必须是文本。');
  if (source.length > 2_000_000) throw new Error('稿子太长了，请使用小于 2 MB 的 TXT 文件。');
  const marker = customMarker.trim();
  const sections = [];
  let title = '';
  let lines = [];
  const flush = () => {
    const text = lines.join('\n').trim();
    if (tokenize(text).length) sections.push({ title, text });
    lines = [];
  };
  for (const line of source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = line.trim();
    const named = trimmed.match(/^\[slide(?:\s*:\s*([^\]]*))?\]$/i);
    if (trimmed === '---' || named || (marker && trimmed === marker)) {
      flush();
      title = named?.[1]?.trim() || '';
    } else lines.push(line);
  }
  flush();
  if (!sections.length) throw new Error('稿子里还没有可读的内容，请输入文字后再开始。');
  const slides = sections.map((section, index) => {
    let offset = 0;
    const sentences = section.text.split(/\n\s*\n/).flatMap(splitSentences).map(text => {
      const units = tokenize(text);
      const sentence = { text, units, start: offset, end: offset + units.length };
      offset = sentence.end;
      return sentence;
    });
    return {
      matching: matchingUnits(sentences.flatMap(sentence => sentence.units), pronunciations),
      title: section.title || `Slide ${String(index + 1).padStart(2, '0')}`,
      sentences, units: sentences.flatMap(sentence => sentence.units), total: offset,
    };
  });
  return { slides, pronunciations, total: slides.reduce((sum, slide) => sum + slide.total, 0) };
}

function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

function similarity(a, b) {
  if (a === b) return 1;
  if (a.startsWith('num:') || b.startsWith('num:') || a.startsWith('term:') || b.startsWith('term:')) return 0;
  if (a.length < 4 || b.length < 4 || Math.max(a.length, b.length) > 48) return 0;
  if (Math.abs(a.length - b.length) > 2) return 0;
  return 1 - editDistance(a, b) / Math.max(a.length, b.length) >= 0.8 ? 0.7 : 0;
}

// Semi-global sequence alignment: tolerate filler, repeats and a few omitted words.
// Every interim hypothesis is aligned from its original anchor, never counted twice.
export function alignHypothesis(reference, heard, anchor) {
  if (!heard.length || !reference.length) return { end: anchor, matches: 0 };
  if (heard.length === 1 && heard[0] === reference[anchor]?.key) {
    return { end: anchor + 1, matches: 1 };
  }
  const start = Math.max(0, anchor - 6);
  const stop = Math.min(reference.length, anchor + heard.length + 12);
  const target = reference.slice(start, stop);
  let row = Array.from({ length: target.length + 1 }, (_, j) => ({
    score: -Math.max(0, start + j - anchor) * 1.5,
    matches: 0, exact: 0, first: -1, end: anchor,
  }));
  for (let i = 0; i < heard.length; i++) {
    const next = [{ ...row[0], score: row[0].score - 1.2 }];
    for (let j = 1; j <= target.length; j++) {
      const sim = similarity(heard[i], target[j - 1].key);
      const prev = row[j - 1];
      const options = [
        { ...row[j], score: row[j].score - 1.2 },
        { ...next[j - 1], score: next[j - 1].score - 1.6 },
      ];
      const position = start + j - 1;
      const skipped = position - (prev.matches ? prev.end : anchor);
      if (sim && skipped <= 2) {
        const weight = COMMON.has(heard[i]) ? 1.6 : 3;
        options.push({
          score: prev.score + weight * sim,
          matches: prev.matches + 1, exact: prev.exact + (sim === 1 ? 1 : 0),
          first: prev.first < 0 ? start + j - 1 : prev.first,
          end: start + j,
        });
      }
      next[j] = options.reduce((best, value) => value.score > best.score ? value : best);
    }
    row = next;
  }
  const best = row.reduce((a, b) => b.score > a.score ? b : a);
  const ratio = best.matches / heard.length;
  const enough = best.matches >= Math.min(2, heard.length) && ratio >= 0.5;
  const singleSafe = heard.length !== 1 || (best.exact === 1 && best.first === anchor);
  const leapSafe = best.first <= anchor || (best.matches >= 2 && best.exact >= 1 &&
    heard.some(word => !COMMON.has(word) && reference.slice(anchor, best.end).some(unit => unit.key === word)));
  return enough && singleSafe && leapSafe && best.end > anchor
    ? { end: best.end, matches: best.matches }
    : { end: anchor, matches: 0 };
}

// Rejoin a unique three-token phrase inside the sentence currently on screen.
// A distant sentence or a repeated phrase cannot serve as a recovery anchor.
function recoverWithinSentence(reference, heard, cursor, sentence) {
  const start = reference.findIndex(unit => unit.end > cursor);
  if (start < 0) return null;
  let best = null;
  for (let index = start; index < reference.length && reference[index].end <= sentence.end; index++) {
    const phrase = reference.slice(index, index + 3);
    if (phrase.length < 3 || phrase.at(-1).end > sentence.end) break;
    if (phrase.filter(unit => !COMMON.has(unit.key)).length < 2) continue;
    const occurrences = reference.filter((unit, position) => unit.end > sentence.start &&
      unit.end <= sentence.end && phrase.every((part, offset) => reference[position + offset]?.key === part.key)).length;
    if (occurrences !== 1) continue;
    for (let offset = 0; offset <= heard.length - 3; offset++) {
      if (!phrase.every((unit, n) => unit.key === heard[offset + n])) continue;
      let length = 3;
      while (reference[index + length]?.end <= sentence.end && reference[index + length]?.key === heard[offset + length]) length++;
      const end = reference[index + length - 1].end;
      if (!best || end > best.end) best = { end, matches: length };
    }
  }
  return best;
}

function consumedPrefixLength(reference, heard, anchor, end) {
  const consumed = sentenceEvidence(reference, heard, { start: anchor, end }, anchor);
  if (consumed.heardEnd) return consumed.heardEnd;
  // Sentences containing only discourse words have no natural-mode keywords.
  let heardEnd = 0;
  for (const unit of reference.filter(unit => unit.end > anchor && unit.end <= end)) {
    const index = heard.indexOf(unit.key, heardEnd);
    if (index >= 0) heardEnd = index + 1;
  }
  return heardEnd;
}

export class Follower {
  constructor(script, { natural = false } = {}) {
    this.script = script;
    this.natural = natural;
    this.naturalEvidence = new Map();
    this.slideIndex = 0;
    this.cursor = 0;
    this.utterances = new Map();
    this.pendingWords = [];
  }
  get slide() { return this.script.slides[this.slideIndex]; }
  get slideComplete() { return this.cursor >= this.slide.total; }
  get complete() { return this.slideComplete && this.slideIndex === this.script.slides.length - 1; }
  get sentenceIndex() {
    const index = this.slide.sentences.findIndex(sentence => this.cursor < sentence.end);
    return index < 0 ? this.slide.sentences.length - 1 : index;
  }
  get sentence() { return this.slide.sentences[this.sentenceIndex]; }
  get wordIndex() { return Math.max(0, this.cursor - this.sentence.start); }
  get progress() {
    return (this.script.slides.slice(0, this.slideIndex).reduce((n, slide) => n + slide.total, 0) + this.cursor) / this.script.total;
  }
  clearHypotheses() {
    this.utterances.clear();
    this.pendingWords = [];
    this.naturalEvidence.clear();
  }
  hear(text, { id = 'default', final = false } = {}) {
    if (this.slideComplete) return { changed: false, matches: 0 };
    let utterance = this.utterances.get(id);
    if (!utterance) {
      utterance = { anchor: this.cursor, final: false, preceding: this.pendingWords, recoverySentence: this.sentenceIndex, recoveryEnd: this.cursor, recoveryFloor: 0 };
      this.pendingWords = [];
      this.utterances.set(id, utterance);
      if (this.utterances.size > 100) this.utterances.delete(this.utterances.keys().next().value);
    }
    if (utterance.final) return { changed: false, matches: 0 };
    const reference = this.slide.matching;
    const anchorIndex = reference.findIndex(unit => unit.end > utterance.anchor);
    const matchAnchor = anchorIndex < 0 ? reference.length : anchorIndex;
    const tokens = matchingUnits(tokenize(text), this.script.pronunciations).map(unit => unit.key);
    if (this.sentenceIndex !== utterance.recoverySentence) {
      utterance.recoveryEnd = utterance.nextRecoveryEnd ?? utterance.recoveryEnd;
      utterance.recoverySentence = this.sentenceIndex;
    }
    if (utterance.recoveryEnd > utterance.anchor) {
      // Recompute against every revision: ASR may insert or remove words in
      // an already consumed prefix, changing its length in transcript tokens.
      const consumed = consumedPrefixLength(reference, tokens, utterance.anchor, utterance.recoveryEnd);
      utterance.recoveryFloor = consumed || Math.min(utterance.recoveryFloor, tokens.length);
    }
    const freshTokens = tokens.slice(utterance.recoveryFloor);
    const match = alignHypothesis(reference, tokens, matchAnchor);
    // Some engines finalize one word at a time. Two adjacent words near the
    // original anchor can re-establish position even after a long unrelated aside.
    // Repeated interim events always use the same anchor and preceding context.
    if (!match.matches && freshTokens.length) {
      const tail = utterance.preceding.concat(freshTokens).slice(-2);
      if (tail.length === 2 && tail.some(word => !COMMON.has(word))) {
        for (let i = matchAnchor; i <= matchAnchor + 2; i++) {
          if (reference[i]?.key === tail[0] && reference[i + 1]?.key === tail[1]) {
            match.end = i + 2;
            match.matches = 2;
            break;
          }
        }
      }
    }
    if (final && !match.matches && this.cursor === utterance.anchor) this.pendingWords = tokens.slice(-1);
    let end = match.end > matchAnchor ? reference[match.end - 1].end : utterance.anchor;
    if (end <= this.cursor && freshTokens.length >= 3) {
      const recovery = recoverWithinSentence(reference, freshTokens, this.cursor, this.sentence);
      if (recovery) { end = recovery.end; match.matches = recovery.matches; }
    }
    let conversational = false;
    if (this.natural) {
      const sentenceIndex = this.sentenceIndex;
      const sentence = this.sentence;
      const recent = freshTokens;
      const current = sentenceEvidence(reference, recent, sentence, Math.max(sentence.start, utterance.anchor));
      const evidenceByUtterance = this.naturalEvidence.get(sentenceIndex) || new Map();
      // Interim revisions replace their own evidence, rather than accumulating
      // guesses from every earlier version of the same transcription.
      evidenceByUtterance.set(id, current.matched);
      const previousEvidence = new Set([...evidenceByUtterance.values()].flatMap(value => [...value]));
      if (end < sentence.end) {
        const supported = new Set([...previousEvidence, ...current.matched]);
        const lastSupported = current.words.filter(word => supported.has(word.position)).at(-1);
        const confirmed = final ? {
          ...current, matched: supported,
          coverage: current.words.length ? supported.size / current.words.length : 0,
          lastMatched: current.words.length > 0 && supported.has(current.words.at(-1).position),
          end: lastSupported?.end ?? sentence.start,
        } : current;
        let progress = naturalProgress(confirmed, final);
        let target = sentence;
        const next = this.slide.sentences[sentenceIndex + 1];
        if (next) {
          const nextEvidence = sentenceEvidence(reference, recent, next);
          const continued = nextSentenceProgress(current, nextEvidence, previousEvidence, this.cursor, sentence, final);
          if (continued) { progress = continued; target = next; }
        }
        if (progress) {
          const position = progress.complete ? target.end : Math.min(progress.end, target.end - 1);
          if (position > end) { end = position; conversational = true; }
        }
      }
      this.naturalEvidence.set(sentenceIndex, evidenceByUtterance);
    }
    // A slide change needs a final result; speculative interim text cannot trigger it.
    if (!final) end = Math.min(end, this.slide.total - 1);
    if (end >= this.sentence.end) {
      const completedEnd = this.slide.sentences.filter(sentence => sentence.end <= end).at(-1)?.end;
      if (completedEnd !== undefined) utterance.nextRecoveryEnd = completedEnd;
    }
    const previous = this.cursor;
    this.cursor = Math.max(this.cursor, end);
    utterance.final = final;
    return { changed: this.cursor !== previous, matches: match.matches, conversational };
  }
  seek(slideIndex, sentenceIndex = 0, wordIndex = 0) {
    this.slideIndex = Math.max(0, Math.min(this.script.slides.length - 1, slideIndex));
    const sentence = this.slide.sentences[Math.max(0, Math.min(this.slide.sentences.length - 1, sentenceIndex))];
    this.cursor = sentence.start + Math.max(0, Math.min(sentence.units.length - 1, wordIndex));
    this.clearHypotheses();
  }
  nextSlide() { this.seek(this.slideIndex + 1); }
  moveSentence(direction) {
    const next = this.sentenceIndex + direction;
    if (next < 0 && this.slideIndex > 0) this.seek(this.slideIndex - 1, this.script.slides[this.slideIndex - 1].sentences.length - 1);
    else if (next >= this.slide.sentences.length && this.slideIndex < this.script.slides.length - 1) this.nextSlide();
    else this.seek(this.slideIndex, next);
  }
  moveWord(direction) {
    this.cursor = Math.max(0, Math.min(this.slide.total - 1, this.cursor + direction));
    this.clearHypotheses();
  }
}
