export function encodeWav(samples, sampleRate = 16000) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const write = (offset, text) => [...text].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
  write(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); write(8, 'WAVE');
  write(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, 'data'); view.setUint32(40, samples.length * 2, true);
  samples.forEach((value, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, value)) * (value < 0 ? 32768 : 32767), true));
  return buffer;
}

export function resample(samples, inputRate, outputRate = 16000) {
  if (inputRate === outputRate) return new Float32Array(samples);
  const ratio = inputRate / outputRate;
  const output = new Float32Array(Math.round(samples.length / ratio));
  for (let i = 0; i < output.length; i++) {
    const position = i * ratio; const left = Math.floor(position); const fraction = position - left;
    output[i] = samples[left] * (1 - fraction) + samples[Math.min(left + 1, samples.length - 1)] * fraction;
  }
  return output;
}

// Capture PCM rather than browser-specific compressed MediaRecorder formats.
// All requests go only to this app's loopback server; audio is kept in memory.
export class LocalSpeechService {
  constructor({ onState = () => {}, onHypothesis = () => {}, onError = () => {} } = {}) {
    Object.assign(this, { onState, onHypothesis, onError });
    this.generation = 0;
    this.sequence = 0;
    this.positionVersion = 0;
    this.active = false;
  }
  newUtterance(preRoll = []) {
    return { id: `local:${this.generation}:${++this.sequence}`, chunks: preRoll, total: preRoll.reduce((n, c) => n + c.length, 0), voiced: false, silence: 0, lastSent: 0 };
  }
  setVocabulary(text, customTerms = []) {
    const terms = text.match(/\b[A-Z][A-Za-z0-9]*(?:[+_-][A-Za-z0-9]+)*|\p{Script=Han}+/gu) || [];
    this.vocabulary = [...new Set([...customTerms, ...terms])].slice(0, 40).join(', ').slice(0, 700);
  }
  resetPosition(muted = false) {
    this.positionVersion++;
    this.muted = muted;
    this.jobs = [];
    this.rollover = null;
    this.utterance = this.newUtterance();
  }
  async start(language, muted = false) {
    this.stop();
    const generation = this.generation;
    const current = () => this.active && generation === this.generation;
    this.active = true;
    this.language = language.startsWith('en') ? 'en' : 'zh';
    this.variant = /TW|Hant/.test(language) ? 't' : 's';
    this.busy = false; this.resetPosition(muted);
    this.onState('connecting');
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('当前浏览器无法访问麦克风，请通过本机网址在 Chrome 或 Safari 中打开。');
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) throw new Error('当前浏览器不支持音频采集，请更换 Chrome 或 Safari。');
      // Use the Mac input device rate. Resample each captured buffer for Whisper.
      this.context = new AudioContext();
      await this.context.resume();
      if (!current()) return;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      if (!current()) { stream.getTracks().forEach(track => track.stop()); return; }
      this.stream = stream;
      stream.getAudioTracks().forEach(track => track.addEventListener('ended', () => {
        if (current()) { this.stop(); this.onError('麦克风已断开，请重新连接后继续。'); }
      }));
      this.source = this.context.createMediaStreamSource(stream);
      this.processor = this.context.createScriptProcessor(1024, 1, 1);
      this.processor.onaudioprocess = event => {
        if (!current() || this.muted) return;
        const chunk = resample(event.inputBuffer.getChannelData(0), this.context.sampleRate);
        this.consume(chunk);
      };
      this.source.connect(this.processor);
      this.processor.connect(this.context.destination);
      this.onState('listening');
    } catch (error) {
      if (!current()) return;
      this.stop();
      const messages = { NotAllowedError: '麦克风权限被拒绝，请在浏览器地址栏的网站设置中允许麦克风。', NotFoundError: '没有可用的麦克风，请检查声音输入设置。', NotReadableError: '麦克风无法读取，可能被其他应用占用。' };
      this.onError(messages[error.name] || error.message || '本机音频采集失败，请重新开始。');
    }
  }
  consume(chunk) {
    const utterance = this.utterance;
    const rms = Math.sqrt(chunk.reduce((sum, value) => sum + value * value, 0) / chunk.length);
    const voiced = rms > 0.008;
    utterance.chunks.push(chunk); utterance.total += chunk.length;
    if (!utterance.voiced && !voiced) {
      // If speech ended exactly at a rolling-window boundary, confirm the
      // preceding window instead of leaving its last word permanently interim.
      if (this.rollover) {
        utterance.silence += chunk.length / 16;
        if (utterance.silence >= 320) {
          this.enqueue(this.rollover, true);
          this.rollover = null;
        }
      }
      // A quarter-second of pre-roll preserves word beginnings without recording silence.
      while (utterance.total > 6000 && utterance.chunks.length > 1) utterance.total -= utterance.chunks.shift().length;
      return;
    }
    if (voiced) {
      this.rollover = null;
      if (!utterance.voiced || utterance.silence > 250) this.onState('speaking');
      utterance.voiced = true; utterance.silence = 0;
    } else utterance.silence += chunk.length / 16;
    if (utterance.silence >= 320 || utterance.total >= 96000) {
      this.enqueue(utterance, utterance.silence >= 320);
      const overlap = [];
      if (utterance.silence < 320) {
        this.rollover = utterance;
        let samples = 0;
        for (let i = utterance.chunks.length - 1; i >= 0 && samples < 8000; i--) {
          overlap.unshift(utterance.chunks[i]);
          samples += utterance.chunks[i].length;
        }
      }
      this.utterance = this.newUtterance(overlap);
      this.onState('listening');
    } else if (utterance.total >= 5600 && performance.now() - utterance.lastSent >= 220) {
      utterance.lastSent = performance.now();
      this.enqueue(utterance, false);
    }
  }
  enqueue(utterance, final) {
    const samples = new Float32Array(utterance.total);
    let offset = 0;
    for (const chunk of utterance.chunks) { samples.set(chunk, offset); offset += chunk.length; }
    const job = { id: utterance.id, samples, final, retries: 0 };
    const existing = this.jobs.findIndex(value => value.id === job.id);
    if (existing >= 0) this.jobs[existing] = job;
    else this.jobs.push(job);
    this.pump();
  }
  async pump() {
    if (!this.active || this.busy || !this.jobs.length) return;
    this.busy = true;
    const generation = this.generation;
    const current = () => this.active && generation === this.generation;
    const job = this.jobs.shift();
    const version = this.positionVersion;
    const controller = new AbortController(); this.controller = controller;
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const params = new URLSearchParams({ language: this.language, variant: this.variant, mode: this.mode || 'fast', hotwords: this.vocabulary || '' });
      const response = await fetch(`/api/transcribe?${params}`, { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: encodeWav(job.samples), signal: controller.signal });
      const result = await response.json();
      if (!current() || version !== this.positionVersion) return;
      if (response.status === 429 && job.retries < 3) {
        job.retries++;
        this.jobs.unshift(job);
        await new Promise(resolve => setTimeout(resolve, 400));
        return;
      }
      if (!response.ok) throw new Error(result.error || '本机识别服务暂时不可用。');
      if (result.text || job.final) this.onHypothesis(result.text || '', { id: job.id, final: job.final });
    } catch (error) {
      if (!current() || version !== this.positionVersion) return;
      this.stop();
      this.onError(error.name === 'AbortError' ? '本机识别超时，请关闭占用 CPU 的应用后重试。' : error.message || '无法连接本机识别服务，请检查启动窗口。');
    } finally {
      clearTimeout(timeout);
      if (current()) { this.busy = false; this.pump(); }
    }
  }
  stop() {
    this.active = false; this.generation++;
    this.rollover = null;
    this.controller?.abort(); this.controller = null;
    if (this.processor) { this.processor.onaudioprocess = null; this.processor.disconnect(); this.processor = null; }
    this.source?.disconnect(); this.source = null;
    this.stream?.getTracks().forEach(track => track.stop()); this.stream = null;
    this.context?.close().catch(() => {}); this.context = null;
    this.jobs = []; this.busy = false;
  }
}
