import { parseScript, tokenize, Follower } from './core.js';
import { SpeechService } from './speech.js';
import { LocalSpeechService } from './local-speech.js';

const $ = id => document.getElementById(id);
const STORAGE_KEY = 'suisheng:script:v1';
const SETTINGS_KEY = 'suisheng:settings:v1';
const SAMPLE = `[slide: Opening · 开场]
Good morning, everyone. Today, I will walk you through our research. Let us start with a simple question.

[slide: The idea · 核心想法]
What if our tools could follow our pace? We built a system that listens, understands, and moves with you. You can pause here and take your time.

[slide: Thank you · 结束]
The best technology gives us room to be human. Thank you for listening.`;

let source = SAMPLE;
let filename = '';
let customMarker = '';
let pronunciationText = '';
let savedSettings = {};
try {
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
  if (saved?.source && parseScript(saved.source, saved.marker, saved.pronunciations || '')) {
    source = saved.source; filename = saved.filename || ''; customMarker = saved.marker || ''; pronunciationText = saved.pronunciations || '';
  }
  savedSettings = JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {};
} catch { /* Private browsing and older drafts may not be available. */ }

let follower = new Follower(parseScript(source, customMarker, pronunciationText), { natural: savedSettings.followMode !== 'literal' });
let running = false;
let demoMode = false;
let speechState = 'ready';
let transition = null;
let transitionTimer;
let demoTimer;
let demoId = 0;
let elapsedMs = 0;
let runStarted = 0;
let wakeLock;
let wakeRequest = false;
let toastTimer;
let editorFileName = '';
let lastTranscript = '';
let unmatched = 0;
let localState = 'loading';
let fileGeneration = 0;

const speech = new SpeechService({
  Recognition: window.SpeechRecognition || window.webkitSpeechRecognition,
  onState(state) { speechState = state; renderStatus(); },
  onHypothesis: receiveSpeech,
  onError: handleSpeechError,
});
const localSpeech = new LocalSpeechService({
  onState(state) { speechState = state; renderStatus(); },
  onHypothesis: receiveSpeech,
  onError: handleSpeechError,
});
function handleSpeechError(message) {
    pause(); speechState = 'error';
    $('error-panel').textContent = message;
    $('error-panel').hidden = false;
    renderStatus();
}
function stopRecognition() { speech.stop(); localSpeech.stop(); }
function updateSpeechVocabulary() {
  const text = follower.sentence.text;
  const words = tokenize(text).map(unit => unit.key);
  const active = follower.script.pronunciations.filter(alias => words.some((_, index) =>
    alias.canonicalWords.every((word, offset) => words[index + offset] === word)));
  localSpeech.setVocabulary(text, active.flatMap(alias => [alias.label, alias.words.join(' ')]));
}
function startRecognition(muted = false) {
  if ($('engine').value.startsWith('local')) {
    if (localState !== 'ready') { handleSpeechError('本机识别正在准备，请稍后再开始，或选择浏览器识别。'); return; }
    localSpeech.mode = $('engine').value === 'local-accurate' ? 'accurate' : 'fast';
    updateSpeechVocabulary();
    if (localSpeech.active) {
      localSpeech.resetPosition(muted);
      speechState = 'listening';
    } else localSpeech.start($('language').value, muted);
  } else speech.start($('language').value);
}

function toast(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4500);
}

function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ language: $('language').value, delay: $('slide-delay').value, font: $('font-size').value, engine: $('engine').value, followMode: $('follow-mode').value })); }
  catch { /* Settings are optional; the active session continues. */ }
}

function autoLanguage(text) {
  const han = (text.match(/\p{Script=Han}/gu) || []).length;
  const latin = (text.match(/[a-z]/gi) || []).length;
  return han > latin / 3 ? 'zh-CN' : 'en-US';
}

$('follow-mode').value = follower.natural ? 'natural' : 'literal';
$('language').value = ['en-US','en-GB','zh-CN','zh-TW'].includes(savedSettings.language) ? savedSettings.language : autoLanguage(source);
$('slide-delay').value = savedSettings.delay === '1' ? '1' : '2';
$('font-size').value = Math.max(28, Math.min(76, Number(savedSettings.font) || (innerWidth < 480 ? 38 : 52)));

async function acquireWakeLock() {
  if (!navigator.wakeLock || wakeLock || wakeRequest || document.visibilityState !== 'visible') return;
  wakeRequest = true;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (!running) { await lock.release(); return; }
    wakeLock = lock;
    lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
  } catch { /* Keep working on browsers without a screen wake lock. */ }
  finally { wakeRequest = false; }
}

function stopClock() {
  if (runStarted) elapsedMs += performance.now() - runStarted;
  runStarted = 0;
}

function pause() {
  running = false;
  stopClock();
  stopRecognition();
  clearTimeout(demoTimer);
  clearTimeout(transitionTimer);
  follower.clearHypotheses();
  if (transition?.deadline) {
    transition.remaining = Math.max(0, transition.deadline - performance.now());
    transition.deadline = 0;
  }
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  speechState = 'paused';
  render();
}

function start() {
  $('error-panel').hidden = true;
  if (follower.complete) {
    follower.seek(0); elapsedMs = 0; lastTranscript = ''; transition = null;
  }
  running = true;
  runStarted = performance.now();
  acquireWakeLock();
  if (transition) {
    if (!demoMode && $('engine').value.startsWith('local')) startRecognition(true);
    resumeTransition();
  }
  else if (demoMode) runDemoSentence();
  else startRecognition();
  render();
}

function toggleRunning() { if (running) pause(); else start(); }

function receiveSpeech(text, meta) {
  if (!running || transition || follower.complete) return;
  if (text.trim()) lastTranscript = text.trim();
  const result = follower.hear(text, meta);
  updateSpeechVocabulary();
  if (result.changed) unmatched = 0;
  else if (meta.final && text.trim() && !result.matches) unmatched++;
  render();
  if (follower.slideComplete) {
    if (follower.complete) finish();
    else beginTransition();
  }
}

function finish() {
  running = false;
  stopClock();
  stopRecognition();
  clearTimeout(demoTimer);
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  speechState = 'complete';
  render();
}

function beginTransition() {
  speech.stop();
  if (localSpeech.active) localSpeech.resetPosition(true);
  clearTimeout(demoTimer);
  follower.clearHypotheses();
  transition = { remaining: Number($('slide-delay').value) * 1000, deadline: 0 };
  if (running) resumeTransition();
  render();
}

function resumeTransition() {
  if (!transition || !running) return;
  transition.deadline = performance.now() + transition.remaining;
  transitionTimer = setTimeout(advanceSlide, transition.remaining);
}

function advanceSlide() {
  if (!transition) return;
  clearTimeout(transitionTimer);
  transition = null;
  follower.nextSlide();
  lastTranscript = ''; unmatched = 0;
  if (running) {
    if (demoMode) runDemoSentence();
    else startRecognition();
  }
  render();
}

function navigate(action) {
  speech.stop(); clearTimeout(demoTimer); clearTimeout(transitionTimer);
  transition = null;
  action();
  lastTranscript = ''; unmatched = 0;
  $('error-panel').hidden = true;
  if (running) {
    if (demoMode) runDemoSentence();
    else startRecognition();
  } else speechState = 'paused';
  render();
}

function finishCurrentSentence() {
  if (follower.complete) return;
  if (transition) { advanceSlide(); return; }
  if (follower.sentence.end < follower.slide.total) {
    navigate(() => follower.moveSentence(1));
    return;
  }
  follower.cursor = follower.slide.total;
  if (follower.complete) finish();
  else beginTransition();
}

function runDemoSentence() {
  clearTimeout(demoTimer);
  if (!running || !demoMode || transition || follower.complete) return;
  speechState = 'speaking';
  const sentence = follower.sentence;
  const remaining = sentence.units.slice(follower.wordIndex);
  const id = `demo:${++demoId}`;
  let index = 0;
  const tick = () => {
    if (!running || !demoMode || transition) return;
    index++;
    const text = remaining.slice(0, index).map(unit => unit.text).join(' ');
    receiveSpeech(text, { id, final: index === remaining.length });
    if (index < remaining.length && running && !transition) demoTimer = setTimeout(tick, 330);
    else if (running && !transition && !follower.complete) demoTimer = setTimeout(runDemoSentence, 550);
  };
  demoTimer = setTimeout(tick, 550);
  renderStatus();
}

function toggleDemo() {
  if (demoMode) {
    pause(); demoMode = false;
    speechState = 'paused'; render();
    toast('已退出模拟演示。按「开始跟读」使用麦克风。');
    return;
  }
  pause();
  demoMode = true;
  start();
  toast('这是模拟语音演示，没有开启麦克风。');
}

function renderSentence() {
  const sentence = follower.sentence;
  const signature = `${follower.slideIndex}:${follower.sentenceIndex}`;
  if ($('sentence').dataset.signature !== signature) {
    $('sentence').replaceChildren();
    let end = 0;
    sentence.units.forEach((unit, index) => {
      $('sentence').append(document.createTextNode(sentence.text.slice(end, unit.start)));
      const span = document.createElement('span');
      span.textContent = unit.text;
      span.className = 'word';
      span.dataset.index = index;
      span.tabIndex = 0;
      span.setAttribute('role', 'button');
      span.setAttribute('aria-label', `从“${unit.text}”开始读`);
      const seek = () => navigate(() => follower.seek(follower.slideIndex, follower.sentenceIndex, index));
      span.addEventListener('click', seek);
      span.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); seek(); }
      });
      $('sentence').append(span);
      end = unit.end;
    });
    $('sentence').append(document.createTextNode(sentence.text.slice(end)));
    $('sentence').dataset.signature = signature;
  }
  for (const word of $('sentence').querySelectorAll('.word')) {
    const index = Number(word.dataset.index);
    word.classList.toggle('read', index < follower.wordIndex);
    word.classList.toggle('current', index === follower.wordIndex && !follower.slideComplete);
    if (index === follower.wordIndex) word.setAttribute('aria-current', 'true');
    else word.removeAttribute('aria-current');
  }
}

function renderSlides() {
  if ($('slide-list').childElementCount !== follower.script.slides.length) {
    $('slide-list').replaceChildren();
    follower.script.slides.forEach((slide, index) => {
      const button = document.createElement('button');
      button.className = 'slide-card';
      const number = document.createElement('span'); number.className = 'slide-number'; number.textContent = String(index + 1).padStart(2, '0');
      const text = document.createElement('span'); text.className = 'slide-card-text';
      const title = document.createElement('span'); title.className = 'slide-title'; title.textContent = slide.title;
      const detail = document.createElement('span'); detail.className = 'slide-detail'; detail.textContent = `${slide.sentences.length} 句 · ${slide.total} 词 / 字`;
      const status = document.createElement('span'); status.className = 'slide-state';
      text.append(title, detail); button.append(number, text, status);
      button.addEventListener('click', () => navigate(() => follower.seek(index)));
      $('slide-list').append(button);
    });
  }
  [...$('slide-list').children].forEach((button, index) => {
    button.classList.toggle('active', index === follower.slideIndex);
    if (index === follower.slideIndex) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
    button.querySelector('.slide-state').textContent = index < follower.slideIndex ? '✓' : index === follower.slideIndex ? '◉' : '';
  });
}

function renderStatus() {
  let text = '准备好了，按下开始跟读';
  if (follower.complete) text = demoMode ? '模拟演示结束' : '已完成整篇稿子';
  else if (transition) text = running ? '本页已读完，请切换幻灯片' : '换页倒计时已暂停';
  else if (demoMode) text = running ? '模拟演示中 · 高亮随模拟语音移动' : '模拟演示已暂停';
  else if (running) {
    const labels = { connecting: '正在连接语音服务…', listening: '正在听，你可以开始读了', speaking: '正在跟随你的声音', reconnecting: '语音连接恢复中，阅读位置已保留…' };
    text = unmatched >= 1 ? '继续读后面的词，或按 → 结束本句' : labels[speechState] || labels.listening;
  } else if (speechState === 'error') text = '连接未就绪，请查看下方提示';
  else if (speechState === 'paused') text = '已暂停，稿子会在这里等你';
  $('status-text').textContent = text;
  $('status-dot').classList.toggle('active', running);
  $('status-dot').classList.toggle('speaking', running && speechState === 'speaking');
  $('sound-bars').classList.toggle('active', running && speechState === 'speaking' && !transition);
  $('start-text').textContent = follower.complete ? '再读一遍' : running ? (demoMode ? '暂停演示' : '暂停跟读') : (demoMode ? '继续演示' : transition ? '继续换页' : speechState === 'ready' ? '开始跟读' : '继续跟读');
  $('start-icon').textContent = running ? 'Ⅱ' : '●';
  $('start-shortcut').hidden = false;
  $('demo-label').hidden = !demoMode;
  $('demo-button').textContent = demoMode ? '■ 退出模拟演示' : '▷ 看看跟随演示';
  $('language').disabled = running;
  $('engine').disabled = running;
  $('follow-mode').disabled = running;
  $('slide-delay').disabled = Boolean(transition);
}

function renderTimer() {
  const seconds = Math.floor((elapsedMs + (runStarted ? performance.now() - runStarted : 0)) / 1000);
  $('elapsed').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  if (transition) {
    const remaining = transition.deadline ? transition.deadline - performance.now() : transition.remaining;
    $('countdown').textContent = String(Math.max(1, Math.ceil(remaining / 1000)));
    $('transition-state').textContent = running ? '倒计时后自动进入下一页稿子' : '已暂停 · 点击继续跟读可恢复倒计时';
  }
}

function render() {
  renderSentence(); renderSlides(); renderStatus(); renderTimer();
  $('slide-total').textContent = String(follower.script.slides.length).padStart(2, '0');
  $('script-name').textContent = filename || '一份稿子，一次专注的表达。';
  $('slide-label').textContent = `SLIDE ${String(follower.slideIndex + 1).padStart(2, '0')} / ${String(follower.script.slides.length).padStart(2, '0')}`;
  $('sentence-label').textContent = `第 ${follower.sentenceIndex + 1} / ${follower.slide.sentences.length} 句`;
  $('transcript').textContent = lastTranscript || '你的声音会出现在这里。';
  const progress = Math.round(follower.progress * 100);
  $('progress-fill').style.width = `${progress}%`;
  $('progress-label').textContent = `整篇进度 ${progress}%`;
  document.querySelector('[role="progressbar"]').setAttribute('aria-valuenow', progress);
  $('transition').hidden = !transition;
  $('completion').hidden = !follower.complete;
  if (transition) {
    $('transition-title').textContent = `请切换到第 ${follower.slideIndex + 2} 张幻灯片`;
    $('transition-detail').textContent = follower.script.slides[follower.slideIndex + 1].title;
  }
  if (follower.complete) $('completion-detail').textContent = demoMode ? '以上是模拟语音演示。退出演示后可使用麦克风。' : '每一句，都按你的节奏。';
  $('prev-sentence').disabled = follower.slideIndex === 0 && follower.sentenceIndex === 0 && follower.wordIndex === 0;
  const label = transition ? '立即进入下一页' : follower.sentence.end < follower.slide.total ? '下一句' :
    follower.slideIndex + 1 === follower.script.slides.length ? '结束整篇' : '本页读完';
  $('next-sentence').disabled = follower.complete;
  $('next-sentence').title = label + ' (→)';
  $('next-sentence').setAttribute('aria-label', label);
  $('next-label').textContent = label;
}

function updateFont() {
  document.documentElement.style.setProperty('--font-size', `${$('font-size').value}px`);
  $('font-value').textContent = $('font-size').value;
}

function reset() {
  pause(); demoMode = false; transition = null;
  follower.seek(0); elapsedMs = 0; lastTranscript = ''; unmatched = 0;
  speechState = 'ready'; $('error-panel').hidden = true;
  render();
}

function openEditor() {
  pause();
  fileGeneration++;
  $('apply-script').disabled = false;
  $('script-editor').value = source;
  $('custom-marker').value = customMarker;
  $('pronunciations').value = pronunciationText;
  editorFileName = filename;
  $('editor-error').hidden = true;
  updateEditorStats();
  $('editor-dialog').showModal();
}

function updateEditorStats() {
  try {
    const parsed = parseScript($('script-editor').value, $('custom-marker').value);
    $('editor-stats').textContent = `${parsed.slides.length} 页 · ${parsed.slides.reduce((sum, slide) => sum + slide.sentences.length, 0)} 句`;
  } catch { $('editor-stats').textContent = '等待输入稿子'; }
}

function validateDraft() {
  fileGeneration++;
  $('apply-script').disabled = false;
  $('editor-error').hidden = true;
  updateEditorStats();
}

function editorError(message) {
  $('editor-error').textContent = message;
  $('editor-error').hidden = false;
}

async function importFile(file) {
  if (!file) return;
  const generation = ++fileGeneration;
  $('apply-script').disabled = true;
  if (!/\.txt$/i.test(file.name)) { editorError('请选择 .txt 格式的稿子。'); return; }
  if (file.size > 2_000_000) { editorError('文件超过 2 MB，请缩小后再导入。'); return; }
  $('apply-script').disabled = true;
  $('editor-stats').textContent = '正在读取文件…';
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (generation !== fileGeneration || !$('editor-dialog').open) return;
    let text;
    if (bytes[0] === 255 && bytes[1] === 254) text = new TextDecoder('utf-16le').decode(bytes);
    else if (bytes[0] === 254 && bytes[1] === 255) text = new TextDecoder('utf-16be').decode(bytes);
    else {
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { text = new TextDecoder('gb18030', { fatal: true }).decode(bytes); }
    }
    if (/^\s*\{\\rtf/i.test(text)) throw new Error('这是富文本。请在 Mac 文本编辑中选「格式 → 制作纯文本」，再存为 .txt。');
    if (text.includes('\0')) throw new Error('文件含有无法读取的字符，请另存为 UTF-8 TXT。');
    parseScript(text, $('custom-marker').value);
    $('script-editor').value = text;
    editorFileName = file.name;
    $('editor-error').hidden = true;
    updateEditorStats();
    $('apply-script').disabled = false;
  } catch (error) { if (generation === fileGeneration) editorError(error.message || '文件读取失败，请另存为 UTF-8 TXT。'); }

}

$('start-button').addEventListener('click', toggleRunning);
$('prev-sentence').addEventListener('click', () => navigate(() => follower.moveSentence(-1)));
$('next-sentence').addEventListener('click', finishCurrentSentence);
$('restart-sentence').addEventListener('click', () => navigate(() => follower.seek(follower.slideIndex, follower.sentenceIndex)));
$('transition-now').addEventListener('click', advanceSlide);
$('start-over').addEventListener('click', reset);
$('demo-button').addEventListener('click', toggleDemo);
$('help-demo').addEventListener('click', () => { $('help-dialog').close(); if (!demoMode) toggleDemo(); else start(); });
$('edit-script').addEventListener('click', openEditor);
$('help-button').addEventListener('click', () => { pause(); $('help-dialog').showModal(); });
$('load-sample').addEventListener('click', () => { fileGeneration++; $('apply-script').disabled = false; $('script-editor').value = SAMPLE; editorFileName = ''; $('editor-error').hidden = true; updateEditorStats(); });
$('script-editor').addEventListener('input', validateDraft);
$('custom-marker').addEventListener('input', validateDraft);
$('pronunciations').addEventListener('input', validateDraft);
$('file-input').addEventListener('change', event => { importFile(event.target.files[0]); event.target.value = ''; });
for (const type of ['dragenter', 'dragover']) $('drop-zone').addEventListener(type, event => { event.preventDefault(); $('drop-zone').classList.add('drag-over'); });
for (const type of ['dragleave', 'drop']) $('drop-zone').addEventListener(type, event => { event.preventDefault(); $('drop-zone').classList.remove('drag-over'); });
$('drop-zone').addEventListener('drop', event => importFile(event.dataTransfer.files[0]));
$('apply-script').addEventListener('click', () => {
  try {
    const text = $('script-editor').value;
    const marker = $('custom-marker').value.trim();
    const draftPronunciations = $('pronunciations').value.trim();
    const parsed = parseScript(text, marker, draftPronunciations);
    pause(); demoMode = false; transition = null;
    source = text; customMarker = marker; filename = editorFileName; pronunciationText = draftPronunciations;
    follower = new Follower(parsed, { natural: $('follow-mode').value === 'natural' });
    $('sentence').dataset.signature = ''; $('slide-list').replaceChildren();
    elapsedMs = 0; lastTranscript = ''; unmatched = 0; speechState = 'ready';
    const detectedLanguage = autoLanguage(parsed.slides.map(slide => slide.sentences.map(sentence => sentence.text).join(' ')).join(' '));
    if (!$('language').value.startsWith(detectedLanguage.slice(0, 2))) $('language').value = detectedLanguage;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ source, marker, filename, pronunciations: pronunciationText })); }
    catch { toast('稿子已载入，但浏览器无法保存草稿。刷新前请保留原 TXT。'); }
    saveSettings();
    $('editor-dialog').close(); $('error-panel').hidden = true; render();
  } catch (error) { editorError(error.message); }
});
$('sample-download').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob(['\uFEFF' + SAMPLE], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url; link.download = '随声-稿子格式示例.txt'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$('font-size').addEventListener('input', () => { updateFont(); saveSettings(); });
$('follow-mode').addEventListener('change', event => { follower.natural = event.target.value === 'natural'; follower.clearHypotheses(); saveSettings(); event.target.blur(); });
$('language').addEventListener('change', event => { saveSettings(); event.target.blur(); });
$('engine').addEventListener('change', event => { savedSettings.engine = $('engine').value; saveSettings(); updatePrivacy(); event.target.blur(); });
$('slide-delay').addEventListener('change', event => { saveSettings(); event.target.blur(); });
$('font-size').addEventListener('pointerup', event => event.target.blur());
$('mirror-button').addEventListener('click', () => {
  const mirrored = $('sentence').classList.toggle('mirrored');
  $('mirror-button').setAttribute('aria-pressed', mirrored);
});
function toggleFocus() {
  const focus = document.body.classList.toggle('focus-mode');
  $('focus-button').setAttribute('aria-pressed', focus);
}
$('focus-button').addEventListener('click', toggleFocus);
document.addEventListener('keydown', event => {
  if ($('editor-dialog').open || $('help-dialog').open || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest('input,textarea,select')) return;
  if (event.isComposing) return;
  const key = event.key.toLowerCase();
  if (key === ' ' || event.code === 'Space') {
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    toggleRunning();
    return;
  }
  if (key === 'enter' && event.target.closest('button,a,[role="button"]')) return;
  if (key === 'arrowleft' || key === 'arrowright') {
    event.preventDefault();
    event.stopPropagation();
    const direction = key === 'arrowleft' ? -1 : 1;
    if (event.repeat) return;
    if (event.shiftKey) navigate(() => follower.seek(follower.slideIndex + direction));
    else if (direction === 1) finishCurrentSentence();
    else navigate(() => follower.moveSentence(-1));
  } else if (key === 'arrowup' || key === 'arrowdown') {
    event.preventDefault(); navigate(() => follower.moveWord(key === 'arrowup' ? -1 : 1));
  } else if (key === 'r') navigate(() => follower.seek(follower.slideIndex, follower.sentenceIndex));
  else if (key === 'f') toggleFocus();
  else if (key === 'escape' && document.body.classList.contains('focus-mode')) toggleFocus();
}, true);
document.addEventListener('visibilitychange', () => { if (running && document.visibilityState === 'visible') acquireWakeLock(); });
window.addEventListener('pagehide', () => { if (running) pause(); });
function updatePrivacy() {
  const local = $('engine').value.startsWith('local');
  $('privacy-note').textContent = local ? '本机 Whisper 识别 · 音频仅在本机内存中处理，不联网、不保存录音。首次识别可能稍慢。' : '稿子保存在此浏览器。浏览器语音识别可能联网处理；请允许麦克风。';
}
async function checkLocalEngine() {
  try {
    const response = await fetch('/health');
    const health = await response.json();
    localState = health.localASR || 'unavailable';
    const option = $('engine').querySelector('[value="local"]');
    option.disabled = localState !== 'ready';
    $('engine').querySelector('[value="local-accurate"]').disabled = localState !== 'ready';
    option.textContent = localState === 'loading' ? '本机模型准备中…' : localState === 'ready' ? '本机英文快速 · 离线' : '本机识别未安装';
    if (localState === 'ready' && savedSettings.engine !== 'browser' && !running && !demoMode) $('engine').value = savedSettings.engine === 'local-accurate' ? 'local-accurate' : 'local';
    if (localState === 'loading') setTimeout(checkLocalEngine, 1000);
    updatePrivacy();
  } catch { localState = 'unavailable'; }
}
setInterval(renderTimer, 200);
updateFont(); render(); checkLocalEngine();
