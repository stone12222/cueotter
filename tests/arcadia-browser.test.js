import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { parseScript } from '../src/core.js';
const require=createRequire(import.meta.url);
const { chromium }=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const scriptPath='scripts/Arcadia_GIST_AM_Compass_Rev_Dec9f.txt';
const scriptText=await readFile(scriptPath,'utf8');
const parsed=parseScript(scriptText);
const live=Boolean(process.env.TEST_AUDIO_WAV);
test(live ? 'actual Arcadia audio follows an imported slide' : 'full Arcadia TXT imports and matches numeric/acronym readings', { timeout:60000 }, async()=>{
 const args=live?['--use-fake-device-for-media-stream',`--use-file-for-fake-audio-capture=${process.env.TEST_AUDIO_WAV}%noloop`,'--use-fake-ui-for-media-stream']:[];
 const browser=await chromium.launch({args});
 const context=await browser.newContext({permissions:live?['microphone']:[]});
 if(!live) {
  await context.route('**/health',r=>r.fulfill({json:{localASR:'unavailable'}}));
  await context.addInitScript(()=>{
   window.__recognizers=[];
   window.SpeechRecognition=class {
    constructor(){window.__recognizers.push(this);}
    start(){queueMicrotask(()=>this.onstart?.());} abort(){}
   };
  });
 }
 const page=await context.newPage();
 const results=[];const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('response',async r=>{if(r.url().includes('/api/transcribe'))results.push(await r.json().catch(()=>({})));});
 try {
  await page.goto('http://127.0.0.1:8765/');
  await page.locator('#edit-script').click();
  await page.locator('#file-input').setInputFiles(scriptPath);
  await page.waitForFunction(()=>document.querySelector('#editor-stats').textContent.startsWith('11 页'));
  await page.locator('#apply-script').click();
  assert.equal(await page.locator('.slide-card').count(),11);
  const slide=Number(process.env.TEST_SLIDE || 4)-1;
  await page.locator('.slide-card').nth(slide).click();
  const prefix=process.env.TEST_SENTENCE || '1.408 gigahertz';
  const sentenceIndex=parsed.slides[slide].sentences.findIndex(s=>s.text.startsWith(prefix));
  assert.ok(sentenceIndex>=0);
  for(let i=0;i<sentenceIndex;i++)await page.locator('#next-sentence').click();
  assert.ok((await page.locator('#sentence').textContent()).startsWith(prefix));
  if(live) {
   await page.waitForFunction(()=>!document.querySelector('#engine [value=local]').disabled);
   await page.locator('#engine').selectOption(process.env.TEST_MODE || 'local');
  }
  await page.locator('#start-button').click();
  if(!live) {
   await page.evaluate(()=>window.__recognizers.at(-1).onresult({resultIndex:0,results:[Object.assign([{transcript:'one point four oh eight gigahertz is one point four zero eight billion cycles per second so following the definition one hundred and forty thousand eight hundred cycles would take one hundred microseconds to finish'}],{isFinal:true})]}));
  }
  const expected=parsed.slides[slide].sentences[sentenceIndex+1].text;
  await page.waitForFunction(expected=>document.querySelector('#sentence').textContent===expected,expected,{timeout:30000});
  assert.deepEqual(errors,[]);
  if(live) {
   await writeFile('test-results/arcadia-'+(process.env.TEST_LABEL || 'numbers')+'.json',JSON.stringify(results,null,2));
   console.log(results);
  }
 } catch (error) {
  console.log('Arcadia state', await page.locator('#sentence').textContent(), await page.locator('.word.current').textContent().catch(()=>''));
  console.log(results);
  await writeFile('test-results/arcadia-failure.json', JSON.stringify(results,null,2));
  throw error;
 } finally {await browser.close();}
});
