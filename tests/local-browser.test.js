// Real PCM capture -> loopback HTTP -> Whisper -> alignment -> UI. No ASR mock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const naturalCase = process.env.TEST_AUDIO_CASE === 'natural';
const repeatedCase = process.env.TEST_AUDIO_CASE === 'repeated';
const nameCase = process.env.TEST_AUDIO_CASE === 'name';
const useFixture = !process.env.TEST_AUDIO_WAV;
const audio = process.env.TEST_AUDIO_WAV || fileURLToPath(new URL(nameCase ? './fixtures/english-name.wav' : repeatedCase ? './fixtures/english-apple-once.wav' : naturalCase ? './fixtures/english-natural.wav' : './fixtures/english-april-two-pages.wav', import.meta.url));
const twoPages = (!naturalCase && useFixture) || process.env.TEST_AUDIO_TWO_PAGES === '1';

test(nameCase ? 'real local ASR follows a configured Chinese name in English without reading ahead' : repeatedCase ? 'real local ASR does not count one spoken phrase as three occurrences' : 'real local ASR follows synthetic microphone audio and changes slides', { timeout: 60000 }, async () => {
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${audio}%noloop`, '--use-fake-ui-for-media-stream'] });
  const context = await browser.newContext({ permissions: ['microphone'], viewport: { width: 1400, height: 1000 } });
  const page = await context.newPage();
  const errors = [], transcripts = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', async response => {
    if (response.url().includes('/api/transcribe')) transcripts.push(await response.json());
  });
  try {
    await page.goto(process.env.TEST_BASE_URL || 'http://127.0.0.1:8765/');
    await page.waitForFunction(() => !document.querySelector('#engine [value=local]').disabled, { timeout: 15000 });
    await page.locator('#edit-script').click();
    const chinese = process.env.TEST_AUDIO_LANGUAGE === 'zh';
    const appleCase = !naturalCase && (useFixture || process.env.TEST_AUDIO_CASE === 'apple');
    const script = nameCase ? 'My name is 李瑶. Welcome everyone.\n---\nWell done.' : repeatedCase ? 'Apple is fast, Apple is fast, Apple is fast.' : naturalCase ? '[slide: Platforms]\nGIST uses a fixed memory latency for each request. AM acknowledges writes at the fabric interface.\n---\nWell done.' : appleCase ? '[slide: Lunch]\nPlease slice the apple before lunch. Then bring fresh water.\n---\nWell done.' : chinese
      ? '[slide: 开场]\n大家好，今天介绍我们的研究。谢谢大家。\n---\n下一页开始。'
      : '[slide: Opening]\nGood morning everyone. Today I will walk you through our research.\n---\nWell done.';
    await page.locator('#file-input').setInputFiles({ name: 'rehearsal.txt', mimeType: 'text/plain', buffer: Buffer.from(script) });
    await page.waitForFunction(expected => document.querySelector('#editor-stats').textContent === expected, repeatedCase ? '1 页 · 1 句' : '2 页 · 3 句');
    if (nameCase) {
      await page.locator('.pronunciation-settings summary').click();
      await page.locator('#pronunciations').fill('李瑶 = Li Yao | Lee Yao | Liyao');
    }
    await page.locator('#apply-script').click();
    await page.locator('#engine').selectOption('local');
    await page.locator('#start-button').click();
    if (nameCase) {
      await page.waitForFunction(() => document.querySelector('.word.current')?.textContent === 'Welcome', null, { timeout: 15000 });
      await page.waitForTimeout(2000);
      assert.equal(await page.locator('.word.current').textContent(), 'Welcome');
      assert.equal(await page.locator('#transition').isVisible(), false);
      assert.equal(await page.locator('#completion').isVisible(), false);
      assert.equal(await page.evaluate(() => document.querySelector('#error-panel').hidden), true);
      assert.deepEqual(errors, []);
      assert.ok(transcripts.some(result => /lee yao|li yao|liyao|李瑶/i.test(result.text)));
      await mkdir('test-results', {recursive:true});
      await writeFile('test-results/local-name-transcripts.json', JSON.stringify(transcripts,null,2));
      return;
    }
    if (repeatedCase) {
      await page.locator('.word.current[data-index="3"]').waitFor({ timeout: 15000 });
      // The fixture contains exactly one phrase. Let its final hypotheses and
      // silence arrive before checking that the other two remain unread.
      await page.waitForTimeout(2500);
      assert.equal(await page.locator('.word.current').getAttribute('data-index'), '3');
      assert.equal(await page.locator('#completion').isVisible(), false);
      assert.equal(await page.locator('#transition').isVisible(), false);
      assert.equal(await page.evaluate(() => document.querySelector('#error-panel').hidden), true);
      assert.deepEqual(errors, []);
      assert.ok(transcripts.some(result => /apple is fast/i.test(result.text)));
      await mkdir('test-results', { recursive: true });
      await writeFile('test-results/local-repeated-transcripts.json', JSON.stringify(transcripts, null, 2));
      return;
    }
    await page.locator('#transition').waitFor({ state: 'visible', timeout: naturalCase ? 20000 : 40000 });
    assert.match(await page.locator('#transition-title').textContent(), /第 2 张/);
    await mkdir('test-results', { recursive: true });
    await page.screenshot({ path: `test-results/local-${naturalCase ? 'natural' : appleCase ? 'apple' : chinese ? 'chinese' : 'english'}-slide-reminder.png` });
    if (twoPages) {
      await page.locator('#transition').waitFor({ state: 'hidden' });
    } else {
      await page.locator('#start-button').click();
      await page.locator('#transition-now').click();
    }
    assert.equal(await page.locator('.word.current').textContent(), chinese ? '下' : 'Well');
    assert.equal(await page.evaluate(() => document.querySelector('#error-panel').hidden), true);
    if (twoPages) await page.locator('#completion').waitFor({ timeout: 20000 });
    assert.deepEqual(errors, []);
    assert.ok(transcripts.some(result => result.text));
    console.log('Actual Whisper transcripts:', transcripts);
    await writeFile(`test-results/local-${naturalCase ? 'natural' : appleCase ? 'apple' : chinese ? 'chinese' : 'english'}-transcripts.json`, JSON.stringify(transcripts, null, 2));
  } catch (error) {
    console.log('Stopped at', await page.locator('#sentence').textContent(), await page.locator('.word.current').textContent().catch(()=>''));
    console.log(transcripts);
    await writeFile('test-results/local-failure.json', JSON.stringify(transcripts,null,2));
    throw error;
  } finally {
    await page.locator('#start-button').evaluate(button => { if (button.textContent.includes('暂停')) button.click(); }).catch(() => {});
    await context.close(); await browser.close();
  }
});
