import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tokenize, parseScript, Follower } from '../src/core.js';
import { matchingUnits } from '../src/spoken.js';
const keys = text => matchingUnits(tokenize(text)).map(unit => unit.key);
const cases = [
 ['1.408', ['one point four zero eight', 'one point four oh eight', '1.408']],
 ['140,800', ['one hundred forty thousand eight hundred', 'one hundred and forty thousand eight hundred', 'one four zero eight zero zero']],
 ['1,100', ['eleven hundred', 'one thousand one hundred']],
 ['8,192', ['eight thousand one hundred ninety two', 'eight one nine two']],
 ['12,288', ['twelve thousand two hundred and eighty eight']],
 ['17,556', ['seventeen thousand five hundred fifty six']],
 ['1K', ['one k', 'one thousand', '1000']],
 ['16K', ['sixteen k', 'sixteen thousand', '16000']],
 ['6.30', ['six point three', 'six point three zero']],
 ['94 percent', ['ninety four percent', '94%']],
 ['GIST', ['gist', 'g i s t']], ['AM+Compass', ['am compass', 'am plus compass', 'a m plus compass']],
 ['WMMAs', ['w m m as', 'w m m a s', 'double u em em ay s']],
 ['HBM', ['h b m']], ['XDLs', ['x d l s']], ['RMSNorm', ['r m s norm']],
 ['GPT-OSS-120B', ['g p t o s s one twenty b', 'g p t o s s one hundred twenty b']],
 ['T_0', ['t zero', 't oh']], ['C1', ['c one']], ['A3 prime', ['a three prime']], ['C++', ['c plus plus']],
 ["WMMA 1's", ['w m m a one']], ["AM's", ['a m s']], ['E2E', ['e two e', 'end to end']],
];
for (const [reference, variants] of cases) test(`spoken forms for ${reference}`, () => {
 for (const variant of variants) assert.deepEqual(keys(variant), keys(reference), variant);
});
test('different numeric values never count as fuzzy matches', () => {
 const follower = new Follower(parseScript('128 layers.'));
 follower.hear('129', { final: true });
 assert.equal(follower.cursor, 0);
});
test('acronym and numeric expansions advance the original displayed token correctly', () => {
 const f = new Follower(parseScript('WMMAs take 140,800 cycles. Next topic.'));
 f.hear('double u em em ay s take one hundred forty thousand eight hundred cycles', { final: true });
 assert.equal(f.sentenceIndex, 1);
 assert.equal(f.wordIndex, 0);
});
test('the supplied Arcadia script has eleven nonempty slides with spoken content only', () => {
 const text=readFileSync('scripts/Arcadia_GIST_AM_Compass_Rev_Dec9f.txt','utf8');
 const script=parseScript(text);
 assert.equal(script.slides.length,11);
 assert.equal(script.slides.at(-1).sentences.at(-1).text,"I'm happy to take any questions.");
 assert.doesNotMatch(text,/Presenter cue|### Spoken script|Planned time|Cumulative/);
 assert.ok(script.slides.every(slide=>slide.total>0));
});
test('two separate percentages do not collapse into their sum', () => {
 assert.deepEqual(keys('53 and 95 percent'), keys('fifty three and ninety five percent'));
 assert.notDeepEqual(keys('53 and 95 percent'), keys('148 percent'));
});
test('a decimal misrecognition remains a different value', () => {
 assert.notDeepEqual(keys('1.408'), keys('1.48'));
 const f=new Follower(parseScript('1.408 gigahertz.'));
 f.hear('1.48', {final:true});
 assert.equal(f.cursor,0);
});

function cardinal(value) {
 const small='zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
 const tens='zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
 if(value<20)return small[value];
 if(value<100)return tens[Math.floor(value/10)]+(value%10?' '+small[value%10]:'');
 if(value<1000)return small[Math.floor(value/100)]+' hundred'+(value%100?' and '+cardinal(value%100):'');
 for(const [scale,name] of [[1e9,'billion'],[1e6,'million'],[1000,'thousand']]) {
  if(value>=scale)return cardinal(Math.floor(value/scale))+' '+name+(value%scale?' '+cardinal(value%scale):'');
 }
}
test('every numeric literal in the supplied script accepts cardinal and digit-by-digit readings', () => {
 const source=readFileSync('scripts/Arcadia_GIST_AM_Compass_Rev_Dec9f.txt','utf8');
 const literals=[...new Set(tokenize(source).map(unit=>unit.text).filter(word=>/^\d/.test(word)))];
 assert.ok(literals.length>30);
 for(const literal of literals) {
  const clean=literal.replace(/,/g,'').replace(/['’]s$/,'');
  const match=clean.match(/^(\d+)(?:\.(\d+))?([kKmMbB])?$/);
  if(!match)continue;
  const [,whole,fraction,suffix]=match;
  const scale=suffix?{k:'thousand',m:'million',b:'billion'}[suffix.toLowerCase()]:'';
  const decimal=fraction?' point '+[...fraction].map(digit=>cardinal(Number(digit))).join(' '):'';
  const spoken=cardinal(Number(whole))+decimal+(scale?' '+scale:'');
  assert.deepEqual(keys(literal),keys(spoken),literal+' / '+spoken);
  const digits=[...whole].map(digit=>cardinal(Number(digit))).join(' ')+decimal+(scale?' '+scale:'');
  assert.deepEqual(keys(literal),keys(digits),literal+' / '+digits);
 }
});
test('ASR can mix acronym letters and letter names in the same result', () => {
 for(const [source, spoken] of [['GIST','gee eye ess tee'], ['WMMA','double you m em a'], ['WMMAs','double u m m ay s'], ['OSS','oh s ess'], ['RTL','are t el']]) {
  assert.deepEqual(keys(source),keys(spoken),source+' / '+spoken);
 }
});
test('letter names in numeric suffixes and notations', () => {
 for(const [reference,spoken] of [['16K','sixteen kay'],['AM+Compass','ay em plus compass'],['T_0','tee zero'],['A1','ay one']]) assert.deepEqual(keys(reference),keys(spoken));
});

test('custom names match Chinese script, joined spelling and configured ASR mistakes at original offsets', () => {
 for (const spoken of ['Li Yao', 'Lee Yao', 'Liyao', '李瑶']) {
  const script=parseScript('My name is 李瑶. Welcome everyone.', '', '李瑶 = Li Yao | Lee Yao | Liyao');
  const f=new Follower(script,{natural:true});
  f.hear('my name is '+spoken,{id:1,final:true});
  assert.equal(f.sentenceIndex,1,spoken);
  assert.equal(f.wordIndex,0);
  assert.equal(script.slides[0].sentences[0].text,'My name is 李瑶.');
 }
});
test('custom names stay distinct and repeated occurrences are not collapsed', () => {
 const script=parseScript('李瑶 meets 张伟, then 李瑶 greets 张伟.', '', '李瑶 = Lee Yao\n张伟 = Zhang Wei');
 const f=new Follower(script,{natural:true});
 f.hear('lee yao meets zhang wei',{id:1,final:true});
 assert.equal(f.complete,false);
 assert.equal(f.cursor,5);
 f.hear('then lee yao greets zhang wei',{id:2,final:true});
 assert.equal(f.complete,true);
});
test('longest custom name wins and unrelated names cannot fuzzy match', () => {
 const f=new Follower(parseScript('Li Yao speaks.', '', 'Li = Lee\nLi Yao = Lee Yao\nLi Yang = Lee Yang'));
 f.hear('lee yang',{id:1,final:true});
 assert.equal(f.cursor,0);
 f.hear('lee yao',{id:2,final:true});
 assert.equal(f.cursor,2);
});
test('malformed and conflicting pronunciations fail with actionable validation', () => {
 for(const input of ['no mapping','李瑶 = ',' = Lee Yao','李瑶 = Lee |','李瑶 = Lee\n李杨 = Lee']) assert.throws(()=>parseScript('Hello.', '', input));
 assert.throws(()=>parseScript('Hello.', '', 'x'.repeat(8001)));
});
