// Canonical matching forms retain the end offset of the displayed script token.
// Display text stays verbatim. These aliases describe spoken English forms.
const SMALL = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const VALUES = new Map(SMALL.map((word, index) => [word, index]));
TENS.forEach((word, index) => VALUES.set(word, (index + 2) * 10));
VALUES.set('oh', 0);
const SCALES = new Map([['thousand', 1000], ['million', 1000000], ['billion', 1000000000]]);
const TERMS = [
  ['w', ['double u', 'double you']], ['l', ['ell', 'el']], ['k', ['kay']],
  ['num:120000000000', ['one twenty b', 'one twenty bee', 'one hundred twenty b', 'one hundred and twenty b', '120 b']],
  ['gist', ['g i s t']], ['am', ['a m', 'ams', 'a ms', 'a m s']], ['amcompass', ['am compass', 'amcompass', 'a m compass', 'a m plus compass', 'am plus compass', 'ay em compass', 'ay em plus compass', 'a em compass', 'a em plus compass']],
  ['wmma', ['w m m a', 'w m m as', 'w m m a s', 'wmmas', 'wmma s', 'double u em em ay s', 'double you em em a s', 'wamma']],
  ['hbm', ['h b m']], ['xdl', ['x d l', 'x d ls', 'x d l s', 'xdls']],
  ['fpga', ['f p g a']], ['rtl', ['r t l']], ['sbm', ['s b m']], ['gpu', ['g p u', 'gpus', 'g p us']],
  ['xcc', ['x c c', 'xccs']], ['simd', ['s i m d']], ['gemm', ['g e m m', 'g e m ms', 'g e m m s', 'gemms', 'gem', 'gems']],
  ['rmsnorm', ['r m s norm', 'rms norm']], ['kv', ['k v']], ['ip', ['i p']], ['cp', ['c p']],
  ['checkwatermark', ['check watermark']], ['rocprof', ['roc prof', 'rock prof']],
  ['asic', ['a s i c']], ['valu', ['v a l u']], ['oss', ['o s s']], ['gpt', ['g p t']],
  ['cpp', ['c++', 'c plus plus']], ['e2e', ['e two e', 'e 2 e', 'end to end']],
  ['f2l', ['f two l', 'f 2 l', 'first to last']], ['t0', ['t zero', 't 0', 't oh']],
  ['a1', ['a one', 'a 1']], ['a2', ['a two', 'a 2']], ['a3', ['a three', 'a 3']],
  ['b1', ['b one', 'b 1']], ['b2', ['b two', 'b 2']], ['b3', ['b three', 'b 3']],
  ['c1', ['c one', 'c 1']], ['l2', ['l two', 'l 2', 'l2s', 'l twos']],
];
const LETTER_NAMES = new Map([['double u', 'w'], ['double you', 'w'], ['em', 'm'], ['en', 'n'], ['ay', 'a'], ['bee', 'b'], ['cee', 'c'], ['dee', 'd'], ['gee', 'g'], ['aitch', 'h'], ['eye', 'i'], ['oh', 'o'], ['are', 'r'], ['kay', 'k'], ['el', 'l'], ['pee', 'p'], ['ess', 's'], ['tee', 't'], ['vee', 'v'], ['ex', 'x']]);
const aliases = [];
LETTER_NAMES.set('see', 'c');
for (const [canonical, forms] of TERMS) {
  for (const form of [canonical, ...forms]) aliases.push({ words: form.split(' '), keys: canonical.split(' ') });
  for (const form of forms) {
    const words = form.split(' ');
    if (!/^[a-z]$/.test(words[0])) continue;
    for (const [name, letter] of LETTER_NAMES) {
      if (letter === words[0]) aliases.push({ words: [...name.split(' '), ...words.slice(1)], keys: canonical.split(' ') });
    }
  }
  // Letter-name expansion is restricted to complete known acronym phrases.
  for (const form of forms.filter(value => value.split(' ').every(letter => /^[a-z]$/.test(letter)))) {
    const phonetic = form.split(' ').map(letter => [...LETTER_NAMES].find(([, value]) => value === letter)?.[0] || letter).join(' ');
    aliases.push({ words: phonetic.split(' '), keys: canonical.split(' ') });
  }
}
aliases.sort((a, b) => b.words.length - a.words.length);
const spelledTerms = TERMS.flatMap(([canonical, forms]) => {
  const spelled = forms.find(form => form.split(' ').length >= 2 && form.split(' ').every(letter => /^[a-z]$/.test(letter)));
  return spelled ? [{ key: canonical, letters: spelled.split(' ') }] : [];
});

function spokenAlias(units, index) {
  let best = aliases.find(({ words }) => words.every((word, offset) => units[index + offset]?.key === word));
  // Recognition can mix letters with their names, e.g. "double you m em a".
  // Resolve those names only when they spell a complete known acronym.
  for (const term of spelledTerms) {
    let position = index;
    for (const letter of term.letters) {
      const forms = [letter, ...[...LETTER_NAMES].filter(([, value]) => value === letter).map(([name]) => name)];
      const matched = forms.map(form => form.split(' ')).find(words => words.every((word, offset) => units[position + offset]?.key === word));
      if (!matched) { position = index; break; }
      position += matched.length;
    }
    if (position === index) continue;
    if (units[position]?.key === 's') position++;
    if (!best || position - index > best.words.length) {
      best = { words: units.slice(index, position).map(unit => unit.key), keys: [term.key] };
    }
  }
  return best;
}

function numberPart(key) {
  const plain = key.replace(/['’]s$|(?<=\d)s$/, '').replace(/,/g, '');
  if (/^\d+(?:\.\d+)?$/.test(plain)) return Number(plain);
  return VALUES.get(plain);
}

function numericPhrase(units, index) {
  const first = units[index].key.replace(/['’]s$/, '');
  const compact = first.match(/^(\d+(?:,\d{3})*(?:\.\d+)?)([kmb])$/);
  if (compact) return { end: index + 1, key: `num:${Number(compact[1].replace(/,/g, '')) * { k: 1000, m: 1000000, b: 1000000000 }[compact[2]]}` };
  if (numberPart(first) === undefined) return null;
  let end = index;
  const parts = [];
  while (end < units.length) {
    const key = units[end].key.replace(/['’]s$/, '');
    if (numberPart(key) !== undefined || key === 'hundred' || SCALES.has(key)) parts.push(key);
    else if (key === 'and' && parts.some(part => part === 'hundred' || SCALES.has(part)) && numberPart(units[end + 1]?.key || '') !== undefined) parts.push(key);
    else break;
    end++;
  }
  const meaningful = parts.filter(key => key !== 'and');
  const values = meaningful.map(numberPart);
  const finalScale = SCALES.get(meaningful.at(-1));
  const digits = finalScale ? values.slice(0, -1) : values;
  let value;
  if (digits.length > 1 && digits.every(part => part !== undefined && part < 10)) {
    value = Number(digits.join('')) * (finalScale || 1);
  } else if (values.length >= 2 && values[0] < 100 && values[1] >= 20 && values[1] < 100 && meaningful.every(key => numberPart(key) !== undefined)) {
    // Examples: twelve eighty -> 1280; one twenty eight -> 128.
    value = values[0] * 100 + values.slice(1).reduce((sum, part) => sum + part, 0);
  } else {
    let total = 0;
    let group = 0;
    for (const key of meaningful) {
      if (key === 'hundred') group = Math.max(1, group) * 100;
      else if (SCALES.has(key)) { total += Math.max(1, group) * SCALES.get(key); group = 0; }
      else group += numberPart(key);
    }
    value = total + group;
  }
  if (units[end]?.key === 'point') {
    let fraction = '';
    let cursor = end + 1;
    while (cursor < units.length) {
      const key = units[cursor].key;
      const digit = numberPart(key);
      if (digit === undefined || !Number.isInteger(digit)) break;
      fraction += /^\d+$/.test(key) ? key : String(digit);
      cursor++;
    }
    if (fraction) { value += Number(`0.${fraction}`); end = cursor; }
  }
  const scale = units[end]?.key === 'kay' ? 'k' : units[end]?.key;
  if (['k', 'm', 'b'].includes(scale)) {
    value *= { k: 1000, m: 1000000, b: 1000000000 }[scale]; end++;
  } else if (SCALES.has(scale)) { value *= SCALES.get(scale); end++; }
  return { end, key: `num:${Number(value.toPrecision(14))}` };
}

export function matchingUnits(units, customAliases = []) {
  const output = [];
  for (let index = 0; index < units.length;) {
    const custom = customAliases.find(alias => alias.words.every((word, offset) => units[index + offset]?.key === word));
    if (custom) {
      index += custom.words.length;
      output.push({ key: custom.key, end: index });
      continue;
    }
    const alias = spokenAlias(units, index);
    if (alias) {
      const end = index + alias.words.length;
      for (const key of alias.keys) output.push({ key, end });
      index = end;
      continue;
    }
    const numeric = numericPhrase(units, index);
    if (numeric) { output.push(numeric); index = numeric.end; continue; }
    output.push({ key: units[index].key === '%' ? 'percent' : units[index].key, end: index + 1 });
    index++;
  }
  return output;
}
