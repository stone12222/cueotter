// Run with a local server on :8765 and Playwright installed (development only).
// These tests inject browser ASR events; they do NOT claim to measure live ASR accuracy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
const require = createRequire(import.meta.url);
const playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:8765/';

function fakeSpeech() {
  window.__speechInstances = [];
  class FakeSpeechRecognition {
    constructor() { this.results = []; window.__speechInstances.push(this); }
    start() { this.active = true; queueMicrotask(() => this.onstart?.()); }
    abort() { this.active = false; }
    emit(text, final = false, index = 0) {
      const result = [{ transcript: text }]; result.isFinal = final;
      this.results[index] = result;
      this.onresult?.({ resultIndex: index, results: this.results });
    }
  }
  window.SpeechRecognition = FakeSpeechRecognition;
  window.webkitSpeechRecognition = FakeSpeechRecognition;
}

test('browser end-to-end', async t => {
  const browser = await playwright[process.env.TEST_BROWSER || 'chromium'].launch({ headless: true });
  const errors = [];
  async function fresh(options = {}) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, ...options });
    await context.addInitScript(fakeSpeech);
    await context.route('**/health', route => route.fulfill({ json: { app: 'suisheng', status: 'ok', localASR: 'unavailable' } }));
    const page = await context.newPage(); page.setDefaultTimeout(6000); page.on('pageerror', error => errors.push(error.message));
    await page.goto(BASE); await page.locator('.word.current').waitFor();
    return { context, page };
  }
  async function apply(page, text, marker = '') {
    await page.locator('#edit-script').click();
    await page.locator('#script-editor').fill(text);
    await page.locator('#custom-marker').fill(marker);
    await page.locator('#apply-script').click();
    assert.equal(await page.locator('#editor-dialog').isVisible(), false);
  }
  async function emit(page, text, final = false, index = 0) {
    await page.evaluate(({ text, final, index }) => window.__speechInstances.at(-1).emit(text, final, index), { text, final, index });
  }
  const current = page => page.locator('.word.current').textContent();
  try {
    await t.test('TXT import, sentence window, live word position and duplicate interim results', async () => {
      const { page, context } = await fresh();
      await page.locator('#edit-script').click();
      await page.locator('#file-input').setInputFiles({ name: 'talk.txt', mimeType: 'text/plain', buffer: Buffer.from('[slide: Intro]\nGood morning everyone. Today we test voice tracking.\n---\nFinish strong.') });
      await page.waitForFunction(() => document.querySelector('#editor-stats').textContent.includes('2 页 · 3 句'));
      assert.match(await page.locator('#editor-stats').textContent(), /2 页 · 3 句/);
      await page.locator('#apply-script').click();
      assert.equal(await page.locator('.slide-card').count(), 2);
      assert.equal(await page.locator('#sentence').textContent(), 'Good morning everyone.');
      await page.locator('#start-button').click();
      await emit(page, 'good'); assert.equal(await current(page), 'morning');
      await emit(page, 'good'); assert.equal(await current(page), 'morning');
      await page.waitForTimeout(800); assert.equal(await current(page), 'morning');
      await emit(page, 'good morning everyone', true);
      assert.equal(await page.locator('#sentence').textContent(), 'Today we test voice tracking.');
      assert.equal(await current(page), 'Today');
      assert.equal(await page.evaluate(() => document.querySelectorAll('.sentence').length), 1);
      await context.close();
    });

    await t.test('slide reminder, frozen countdown, resume, first word of next slide, completion', async () => {
      const { page, context } = await fresh();
      await apply(page, 'Hello everyone.\n---\nFinish strong.');
      await page.locator('#start-button').click();
      await emit(page, 'hello everyone'); assert.equal(await page.locator('#transition').isVisible(), false);
      await emit(page, 'hello everyone', true); assert.equal(await page.locator('#transition').isVisible(), true);
      assert.match(await page.locator('#transition-title').textContent(), /第 2 张/);
      await page.waitForTimeout(400); await page.locator('#start-button').click();
      const frozen = await page.locator('#countdown').textContent();
      await page.waitForTimeout(2100); assert.equal(await page.locator('#countdown').textContent(), frozen);
      assert.equal(await page.locator('#transition').isVisible(), true);
      await page.locator('#start-button').click();
      await page.waitForFunction(() => document.querySelector('#transition').hidden, { timeout: 3000 });
      assert.equal(await current(page), 'Finish');
      assert.match(await page.locator('#slide-label').textContent(), /02 \/ 02/);
      await emit(page, 'finish strong', true);
      assert.equal(await page.locator('#completion').isVisible(), true);
      assert.equal(await page.locator('[role=progressbar]').getAttribute('aria-valuenow'), '100');
      assert.equal(await page.evaluate(() => window.__speechInstances.every(r => !r.active)), true);
      await context.close();
    });

    await t.test('one-second slide setting and immediate continue', async () => {
      const { page, context } = await fresh();
      await apply(page, 'First page.\n---\nSecond page.\n---\nLast page.');
      await page.locator('#slide-delay').selectOption('1');
      await page.locator('#start-button').click(); await emit(page, 'first page', true);
      assert.equal(await page.locator('#transition').isVisible(), true);
      await page.waitForTimeout(1150); assert.equal(await current(page), 'Second');
      await emit(page, 'second page', true); await page.locator('#transition-now').click();
      assert.equal(await current(page), 'Last');
      await context.close();
    });

    await t.test('Chinese custom marker, draft persistence, and automatic language selection', async () => {
      const { page, context } = await fresh();
      await apply(page, '大家好，今天介绍研究。\n>>>\n谢谢大家。', '>>>');
      assert.equal(await page.locator('#language').inputValue(), 'zh-CN');
      await page.locator('#start-button').click(); await emit(page, '大家好');
      assert.equal(await current(page), '今');
      await page.locator('#start-button').click(); await page.reload();
      assert.equal(await page.locator('.slide-card').count(), 2);
      assert.equal(await current(page), '大');
      await context.close();
    });

    await t.test('manual click and keyboard corrections work while the start button has focus', async () => {
      const { page, context } = await fresh();
      await apply(page, 'One two three. Four five six.\n---\nNext slide.');
      await page.locator('#start-button').click();
      await page.keyboard.press('ArrowRight'); assert.equal(await current(page), 'Four');
      await page.keyboard.press('ArrowDown'); assert.equal(await current(page), 'five');
      await page.keyboard.press('r'); assert.equal(await current(page), 'Four');
      await page.locator('.word').nth(2).click(); assert.equal(await current(page), 'six');
      await page.keyboard.press('Shift+ArrowRight'); assert.equal(await current(page), 'Next');
      await page.keyboard.press('f'); assert.equal(await page.locator('body').evaluate(e => e.classList.contains('focus-mode')), true);
      await page.keyboard.press('Escape'); assert.equal(await page.locator('body').evaluate(e => e.classList.contains('focus-mode')), false);
      await context.close();
    });

    await t.test('microphone rejection is actionable and preserves position', async () => {
      const { page, context } = await fresh();
      await page.locator('#start-button').click(); await emit(page, 'good');
      await page.evaluate(() => window.__speechInstances.at(-1).onerror({ error: 'not-allowed' }));
      assert.match(await page.locator('#error-panel').textContent(), /麦克风权限/);
      assert.equal(await current(page), 'morning');
      assert.equal(await page.locator('#language').isEnabled(), true);
      assert.equal(await page.evaluate(() => window.__speechInstances.every(r => !r.active)), true);
      await context.close();
    });

    await t.test('demo really advances and is clearly labelled as simulated', async () => {
      const { page, context } = await fresh();
      await page.locator('#demo-button').click();
      await page.waitForTimeout(950);
      assert.equal(await page.locator('#demo-label').isVisible(), true);
      assert.equal(await page.evaluate(() => window.__speechInstances.length), 0);
      assert.notEqual(await current(page), 'Good');
      await page.locator('#demo-button').click();
      const stopped = await current(page); await page.waitForTimeout(600); assert.equal(await current(page), stopped);
      assert.equal(await page.locator('#demo-label').isVisible(), false);
      await context.close();
    });

    await t.test('editor rejects empty input and oversized or non-TXT files', async () => {
      const { page, context } = await fresh();
      await page.locator('#edit-script').click(); await page.locator('#script-editor').fill('---');
      await page.locator('#apply-script').click(); assert.equal(await page.locator('#editor-error').isVisible(), true);
      await page.locator('#file-input').setInputFiles({ name: 'bad.pdf', mimeType: 'application/pdf', buffer: Buffer.from('test') });
      assert.match(await page.locator('#editor-error').textContent(), /txt/);
      await page.locator('#file-input').setInputFiles({ name: 'big.txt', mimeType: 'text/plain', buffer: Buffer.alloc(2_000_001, 97) });
      assert.match(await page.locator('#editor-error').textContent(), /2 MB/);
      await context.close();
    });

    await t.test('UTF-16 TXT import, literal HTML text, no script execution', async () => {
      const { page, context } = await fresh(); await page.locator('#edit-script').click();
      await page.locator('#file-input').setInputFiles({ name: 'utf16.txt', mimeType: 'text/plain', buffer: Buffer.from('\uFEFF你好世界。\n---\n<script>window.pwned=true</script>', 'utf16le') });
      await page.locator('#apply-script').click(); assert.equal(await current(page), '你');
      await page.locator('.slide-card').nth(1).click();
      assert.match(await page.locator('#sentence').textContent(), /<script>/);
      assert.equal(await page.evaluate(() => window.pwned), undefined);
      await context.close();
    });

    await t.test('desktop and mobile layouts, mirror, font control, screenshots', async () => {
      await mkdir('test-results', { recursive: true });
      const desktop = await fresh();
      await desktop.page.screenshot({ path: 'test-results/desktop.png', fullPage: true });
      await desktop.page.locator('#mirror-button').click(); assert.equal(await desktop.page.locator('#mirror-button').getAttribute('aria-pressed'), 'true');
      await desktop.page.locator('#font-size').fill('70');
      assert.equal(await desktop.page.locator('#sentence').evaluate(e => getComputedStyle(e).fontSize), '70px');
      await desktop.context.close();
      const mobile = await fresh({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 1 });
      assert.equal(await mobile.page.evaluate(() => document.documentElement.scrollWidth <= 390), true);
      await mobile.page.screenshot({ path: 'test-results/mobile.png', fullPage: true });
      await mobile.page.locator('#edit-script').click();
      assert.equal(await mobile.page.evaluate(() => document.documentElement.scrollWidth <= 390), true);
      await mobile.page.screenshot({ path: 'test-results/mobile-editor.png', fullPage: true });
      await mobile.context.close();
    });

    await t.test('Mac TXT import and recovery from three misheard sentence endings', async () => {
      const { page, context } = await fresh();
      await page.locator('#language').selectOption('en-GB');
      await page.locator('#edit-script').click();
      const script = '[slide: Fruit]\rPlease slice the apple. Pick a pear.\r---\rFinish with grapes.';
      await page.locator('#file-input').setInputFiles({ name: 'speaker.TXT', mimeType: 'text/plain', buffer: Buffer.from('\uFEFF' + script) });
      await page.waitForFunction(() => document.querySelector('#editor-stats').textContent === '2 页 · 3 句');
      await page.locator('#apply-script').click();
      assert.equal(await page.locator('#language').inputValue(), 'en-GB');
      await page.locator('#start-button').click();
      await emit(page, 'please slice the april', true);
      assert.equal(await current(page), 'apple');
      await page.keyboard.press('ArrowRight');
      assert.equal(await current(page), 'Pick');
      await emit(page, 'pick a pair', true);
      assert.equal(await current(page), 'pear');
      await page.locator('#next-sentence').click();
      assert.equal(await page.locator('#transition').isVisible(), true);
      await page.locator('#transition-now').click();
      await emit(page, 'finish with grace', true);
      assert.equal(await current(page), 'grapes');
      await page.keyboard.press('ArrowRight');
      assert.equal(await page.locator('#completion').isVisible(), true);
      assert.equal(await page.evaluate(() => window.__speechInstances.every(r => !r.active)), true);
      await context.close();
    });
    await t.test('failed TXT import cannot silently apply old draft and manual edits recover', async () => {
      const { page, context } = await fresh();
      await page.locator('#edit-script').click();
      await page.locator('#file-input').setInputFiles({ name: 'disguised.txt', mimeType: 'text/plain', buffer: Buffer.from('{\\rtf1 rich text}') });
      await page.locator('#editor-error').waitFor();
      assert.equal(await page.locator('#apply-script').isDisabled(), true);
      await page.locator('#script-editor').fill('New script.');
      await page.locator('#apply-script').click();
      assert.equal(await current(page), 'New');
      await context.close();
    });
    await t.test('left and right shortcuts work after controls or words receive focus', async () => {
      const { page, context } = await fresh();
      await apply(page, 'First sentence. Second sentence. Third sentence.\n---\nLast sentence.');
      await page.locator('#language').selectOption('en-GB');
      await page.keyboard.press('ArrowRight');
      assert.equal(await current(page), 'Second');
      await page.keyboard.press('ArrowLeft');
      assert.equal(await current(page), 'First');
      await page.locator('#start-button').click();
      await page.keyboard.down('ArrowRight');
      assert.equal(await current(page), 'Second');
      await page.keyboard.down('ArrowRight');
      assert.equal(await current(page), 'Second');
      await page.keyboard.up('ArrowRight');
      await page.locator('.word').nth(1).focus();
      await page.keyboard.press('ArrowLeft');
      assert.equal(await current(page), 'First');
      assert.equal(await page.locator('#start-text').textContent(), '暂停跟读');
      await page.locator('#font-size').click();
      await page.keyboard.press('ArrowRight');
      assert.equal(await current(page), 'Second');
      await page.keyboard.press('ArrowRight');
      assert.equal(await current(page), 'Third');
      await page.keyboard.press('ArrowRight');
      assert.equal(await page.locator('#transition').isVisible(), true);
      await page.keyboard.press('ArrowRight');
      assert.equal(await current(page), 'Last');
      await page.keyboard.press('ArrowRight');
      assert.equal(await page.locator('#completion').isVisible(), true);
      await context.close();
    });
    await t.test('Space toggles playback while a button or word has focus', async () => {
      const { page, context } = await fresh();
      await page.locator('#start-button').focus();
      await page.keyboard.press('Space');
      assert.equal(await page.locator('#start-text').textContent(), '暂停跟读');
      await page.keyboard.down('Space');
      await page.keyboard.down('Space');
      await page.keyboard.up('Space');
      assert.equal(await page.locator('#start-text').textContent(), '继续跟读');
      await page.locator('.word').first().focus();
      await page.keyboard.press('Space');
      assert.equal(await page.locator('#start-text').textContent(), '暂停跟读');
      assert.equal(await current(page), 'Good');
      await context.close();
    });
    await t.test('Space respects text editing and resumes a paused session', async () => {
      const { page, context } = await fresh();
      await page.locator('#edit-script').click();
      await page.locator('#script-editor').fill('Hello');
      await page.keyboard.press('End');
      await page.keyboard.press('Space');
      assert.equal(await page.locator('#script-editor').inputValue(), 'Hello ');
      assert.equal(await page.evaluate(() => window.__speechInstances.length), 0);
      await page.locator('#apply-script').click();
      await page.locator('#start-button').click();
      await page.locator('#start-button').click();
      await page.keyboard.press('Space');
      assert.equal(await current(page), 'Hello');
      assert.equal(await page.locator('#start-text').textContent(), '暂停跟读');
      await context.close();
    });
    await t.test('natural expression follows paraphrases and can switch back to literal', async () => {
      const { page, context } = await fresh();
      assert.equal(await page.locator('#follow-mode').inputValue(), 'natural');
      await apply(page, 'GIST uses a fixed memory latency for each request. AM acknowledges writes at the fabric interface.');
      await page.locator('#start-button').click();
      await emit(page, 'so gist just uses a fixed delay in memory', true);
      await emit(page, 'in am writes get acknowledged right at the fabric interface', true, 1);
      assert.equal(await page.locator('#completion').isVisible(), true);
      await page.locator('#start-over').click();
      await page.locator('#follow-mode').selectOption('literal');
      await page.reload();
      assert.equal(await page.locator('#follow-mode').inputValue(), 'literal');
      await page.locator('#start-button').click();
      await emit(page, 'in am writes get acknowledged right at the fabric interface', true);
      assert.equal(await page.locator('#completion').isVisible(), false);
      assert.equal(await current(page), 'GIST');
      await page.keyboard.press('ArrowRight');
      assert.equal(await current(page), 'AM');
      await context.close();
    });
    await t.test('repeated Apple clauses advance by occurrence and never finish after the first mention', async () => {
      const { page, context } = await fresh();
      await apply(page, 'Apple is fast, Apple is fast, Apple is fast.\n---\nWell done.');
      await page.locator('#start-button').click();
      await emit(page, 'apple');
      assert.equal(await page.locator('.word.current').getAttribute('data-index'), '1');
      await emit(page, 'apple is fast', true);
      assert.equal(await page.locator('.word.current').getAttribute('data-index'), '3');
      assert.equal(await page.locator('#transition').isVisible(), false);
      await emit(page, 'apple is fast', true); // Duplicate final callback.
      assert.equal(await page.locator('.word.current').getAttribute('data-index'), '3');
      await emit(page, 'apple is fast', true, 1);
      assert.equal(await page.locator('.word.current').getAttribute('data-index'), '6');
      assert.equal(await page.locator('#transition').isVisible(), false);
      await emit(page, 'apple is fast', true, 2);
      assert.equal(await page.locator('#transition').isVisible(), true);
      await context.close();
    });
    await t.test('identical next sentences cannot reuse an old interim or final result', async () => {
      const { page, context } = await fresh();
      await apply(page, 'Apple is fast. Apple is fast. Apple is fast.');
      await page.locator('#start-button').click();
      await emit(page, 'apple is fast');
      assert.match(await page.locator('#sentence-label').textContent(), /第 2 \/ 3 句/);
      for (let i = 0; i < 3; i++) await emit(page, 'apple is fast');
      await emit(page, 'well actually so apple is fast');
      assert.match(await page.locator('#sentence-label').textContent(), /第 2 \/ 3 句/);
      await emit(page, 'apple is fast', true);
      assert.match(await page.locator('#sentence-label').textContent(), /第 2 \/ 3 句/);
      assert.equal(await current(page), 'Apple');
      await emit(page, 'apple is fast', true, 1);
      assert.match(await page.locator('#sentence-label').textContent(), /第 3 \/ 3 句/);
      assert.equal(await page.locator('#completion').isVisible(), false);
      await context.close();
    });
    await t.test('custom names save with the script, validate conflicts, and follow configured pronunciations', async () => {
      const {page,context}=await fresh();
      await page.locator('#edit-script').click();
      await page.locator('#script-editor').fill('My name is 李瑶. Welcome everyone.');
      await page.locator('.pronunciation-settings summary').click();
      await page.locator('#pronunciations').fill('李瑶 = Lee Yao | Liyao');
      await page.locator('#apply-script').click();
      await page.reload();
      await page.locator('#start-button').click();
      await emit(page,'my name is lee yao',true);
      assert.equal(await current(page),'Welcome');
      await page.locator('#edit-script').click();
      assert.equal(await page.locator('#pronunciations').inputValue(),'李瑶 = Lee Yao | Liyao');
      await page.locator('.pronunciation-settings summary').click();
      await page.locator('#pronunciations').fill('李瑶 = Lee\n李杨 = Lee');
      await page.locator('#apply-script').click();
      assert.equal(await page.locator('#editor-dialog').isVisible(),true);
      assert.match(await page.locator('#editor-error').textContent(),/对应了多个词/);
      await context.close();
    });
    await t.test('no unexpected browser JavaScript errors', () => assert.deepEqual(errors, []));
  } finally { await browser.close(); }
});
