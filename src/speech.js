export const SPEECH_ERRORS = {
  'not-allowed': '麦克风权限被拒绝。请在浏览器地址栏的网站设置中允许麦克风，然后重新开始。Safari 还需要在系统设置中允许语音识别。',
  'service-not-allowed': '浏览器无法使用语音识别服务。请尝试最新版 Chrome，或检查 Safari 的 Siri 与听写设置。',
  'audio-capture': '没有可用的麦克风。请连接麦克风，并检查系统的声音输入设置。',
  'language-not-supported': '当前识别语言不可用，请更换语言后重新开始。',
  network: '语音服务连接失败。请检查网络后重试；本机稿子和阅读位置已保留。',
  timeout: '语音服务没有响应。请检查麦克风权限和网络，再重新开始。',
};

export class SpeechService {
  constructor({ Recognition, onState = () => {}, onHypothesis = () => {}, onError = () => {}, schedule = (fn, ms) => setTimeout(fn, ms), cancel = id => clearTimeout(id) }) {
    Object.assign(this, { Recognition, onState, onHypothesis, onError, schedule, cancel });
    this.generation = 0;
    this.epoch = 0;
    this.active = false;
    this.failures = 0;
  }
  start(language) {
    this.stop();
    if (!this.Recognition) {
      this.onError('当前浏览器没有语音识别功能。请用最新版 Chrome 或 Safari 打开本机地址。');
      return;
    }
    this.language = language;
    this.active = true;
    this.failures = 0;
    this.connect(this.generation);
  }
  connect(generation) {
    if (!this.active || generation !== this.generation) return;
    const recognition = new this.Recognition();
    this.recognition = recognition;
    const epoch = ++this.epoch;
    const current = () => this.active && generation === this.generation && this.recognition === recognition;
    recognition.lang = this.language;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    let errorCode = '';
    let receivedResult = false;
    this.onState('connecting');
    this.startupTimer = this.schedule(() => {
      if (current()) this.fail('timeout');
    }, 12000);
    recognition.onstart = () => {
      if (!current()) return;
      this.cancel(this.startupTimer);
      this.onState('listening');
    };
    recognition.onspeechstart = () => { if (current()) this.onState('speaking'); };
    recognition.onspeechend = () => { if (current()) this.onState('listening'); };
    recognition.onresult = event => {
      if (!current()) return;
      receivedResult = true;
      this.failures = 0;
      for (let i = event.resultIndex; i < event.results.length; i++) {
        if (!current()) break;
        const result = event.results[i];
        this.onHypothesis(result[0].transcript, { id: `${epoch}:${i}`, final: result.isFinal });
      }
    };
    recognition.onerror = event => {
      if (!current()) return;
      errorCode = event.error;
      if (!['no-speech', 'network', 'aborted'].includes(errorCode)) this.fail(errorCode);
    };
    recognition.onend = () => {
      if (!current()) return;
      this.cancel(this.startupTimer);
      if (errorCode === 'network' || (errorCode === 'aborted' && !receivedResult)) this.failures++;
      if (this.failures >= 3) { this.fail(errorCode || 'network'); return; }
      this.onState('reconnecting');
      this.retryTimer = this.schedule(() => this.connect(generation), Math.min(2500, 350 * 2 ** this.failures));
    };
    try { recognition.start(); }
    catch (error) { this.fail(error.name === 'NotAllowedError' ? 'not-allowed' : 'timeout'); }
  }
  fail(code) {
    this.stop();
    this.onError(SPEECH_ERRORS[code] || `语音识别暂时不可用（${code}），请重新开始或更换浏览器。`);
  }
  stop() {
    this.active = false;
    this.generation++;
    this.cancel(this.startupTimer);
    this.cancel(this.retryTimer);
    const recognition = this.recognition;
    this.recognition = null;
    if (recognition) {
      recognition.onstart = recognition.onend = recognition.onerror = recognition.onresult = null;
      recognition.onspeechstart = recognition.onspeechend = null;
      try { recognition.abort(); } catch { /* Already ended. */ }
    }
  }
}
