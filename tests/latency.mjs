import { createRequire } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const audio = process.env.TEST_AUDIO_WAV || '/private/tmp/cue-fast.wav';
const text = process.env.TEST_SCRIPT || 'Today we compare how these models behave under pressure. The results show that every system follows a different path through the same workload.';
const browser = await chromium.launch({args:['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${audio}%noloop`, '--use-fake-ui-for-media-stream']});
const context = await browser.newContext({ permissions:['microphone'] });
const page = await context.newPage();
const responses = [];
page.on('response', async response => {
  if (response.url().includes('/api/transcribe')) responses.push(await response.json().catch(()=>({})));
});
try {
  await page.goto(process.env.TEST_BASE_URL || 'http://127.0.0.1:8765/');
  await page.locator('#edit-script').click();
  await page.locator('#script-editor').fill(text);
  await page.locator('#apply-script').click();
  await page.waitForFunction(()=>!document.querySelector('#engine [value=local]').disabled);
  await page.locator('#engine').selectOption('local');
  await page.evaluate(()=>{
    window.__moves=[];
    const getMedia=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia=async (...args)=>{const stream=await getMedia(...args); window.__audioStart=performance.now(); return stream;};
    new MutationObserver(()=>{
      const word=document.querySelector('.word.current');
      const position = document.querySelector('#sentence-label').textContent+':'+word?.dataset.index;
      if (position!==window.__lastPosition && window.__audioStart) {
        window.__moves.push({ms:performance.now()-window.__audioStart, position, word:word?.textContent});
        window.__lastPosition=position;
      }
    }).observe(document.querySelector('#sentence'),{subtree:true,attributes:true,childList:true});
  });
  await page.locator('#start-button').click();
  await page.waitForTimeout(12000);
  const result=await page.evaluate(()=>({moves:window.__moves,completed:!document.querySelector('#completion').hidden,error:document.querySelector('#error-panel').textContent}));
  result.responses=responses;
  await writeFile(process.env.TEST_OUTPUT || 'test-results/latency.json',JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));
} finally {await browser.close();}
