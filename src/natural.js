// Local keyword recovery for conversational delivery. All offsets still point
// into the original script. This does not require another recognition model.
const WEAK = new Set(('a an the this that these those it its i you he she we they me my your our their ' +
  'is am are was were be been being im youre were theyre hes shes its thats theres ' +
  'have has had having do does did doing will would can could should may might must ' +
  'of to in on at for from by with as and or but so then if than because while ' +
  'about into through over under out up down here there now today just really very ' +
  'basically actually well okay ok um uh like lets let please some any every each ' +
  'also still already only even more most much many such how what which when where ' +
  'who why both all other another one own say says said mean means thing things ' +
  'look looks get gets got make makes made take takes use uses used using').split(' '));
const FORMS = new Map();
for (const group of [
  'latency delay', 'reduce reduces reduced reducing shrink shrinks decrease decreases decreased',
  'improve improves improved improving', 'run runs running ran runtime',
  'measure measures measured measuring measurement measurements', 'count counts counted counting',
  'wait waits waited waiting', 'read reads reading', 'write writes written writing wrote',
  'acknowledge acknowledges acknowledged acknowledging',
  'compute computes computing computation', 'return returns returned returning',
  'receive receives received receiving', 'grow grows grew growing increase increases increased',
  'early earlier sooner', 'real actual', 'fast faster quick quicker', 'different differs differ difference differences',
  'not dont doesnt didnt isnt arent wasnt werent wont wouldnt cant cannot',
]) {
  const [canonical, ...forms] = group.split(' ');
  FORMS.set(canonical, canonical);
  for (const form of forms) FORMS.set(form, canonical);
}

export function keyword(key) {
  if (key.startsWith('num:') || key.startsWith('term:')) return key;
  if (key === 'am') return key; // AM is an important platform name in this script.
  if (WEAK.has(key)) return null;
  if (FORMS.has(key)) return FORMS.get(key);
  if (key.length > 4 && key.endsWith('ies')) return key.slice(0, -3) + 'y';
  if (key.length > 4 && key.endsWith('s') && !/(ss|us|is)$/.test(key)) return key.slice(0, -1);
  return key.length >= 3 ? key : null;
}

export function sentenceEvidence(reference, heard, sentence, anchor = sentence.start) {
  const words = reference.map((unit, position) => ({ ...unit, position, keyword: keyword(unit.key) }))
    .filter(unit => unit.end > sentence.start && unit.end <= sentence.end && unit.keyword);
  const vocabulary = new Set(words.map(unit => unit.keyword));
  const heardWords = heard.map(keyword);
  const matched = new Set();
  let frontier = words.find(word => word.end > anchor)?.position ?? reference.length;
  let heardEnd = 0;
  for (let heardIndex = 0; heardIndex < heardWords.length; heardIndex++) {
    const key = heardWords[heardIndex];
    if (!key) continue;
    const candidates = words.filter(word => word.end > anchor && word.keyword === key && !matched.has(word.position));
    if (!candidates.length) continue;
    // Prefer the occurrence closest to the preceding context. Ties resolve to
    // the earlier occurrence, so one Apple cannot become the last Apple.
    const chosen = candidates.reduce((best, word) =>
      Math.abs(word.position - frontier) < Math.abs(best.position - frontier) ? word : best);
    matched.add(chosen.position);
    frontier = chosen.position + 1;
    heardEnd = heardIndex + 1;
  }
  const last = words.filter(word => matched.has(word.position)).at(-1);
  return {
    words, vocabulary, matched, heardWords, heardEnd,
    coverage: words.length ? matched.size / words.length : 0,
    end: last?.end ?? sentence.start,
    lastMatched: words.length > 0 && matched.has(words.at(-1).position),
  };
}

export function naturalProgress(evidence, final) {
  const matchedKeys = new Set(evidence.words.filter(word => evidence.matched.has(word.position)).map(word => word.keyword));
  if (matchedKeys.size < 2 || evidence.matched.size < 2 || evidence.coverage < 0.45) return null;
  const complete = final && evidence.coverage >= 0.6 && evidence.lastMatched;
  return { end: evidence.end, complete };
}

export function nextSentenceProgress(current, next, previousEvidence, cursor, sentence, final) {
  const supported = new Set([...previousEvidence, ...current.matched]);
  const coverage = current.words.length ? supported.size / current.words.length : 0;
  const alreadyRead = cursor >= sentence.start + (sentence.end - sentence.start) * 0.65;
  if (!alreadyRead && (supported.size < 2 || coverage < 0.5)) return null;
  const distinctive = new Set(next.words.filter(word => next.matched.has(word.position) && !current.vocabulary.has(word.keyword))
    .map(word => word.keyword));
  if (next.matched.size < 3 || next.coverage < 0.5 || distinctive.size < 2) return null;
  return { end: next.end, complete: final && next.coverage >= 0.6 && next.lastMatched };
}
