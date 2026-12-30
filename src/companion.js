// Travel companion: a one-to-one call with GPT-Live that sees through the camera.
// The interpreter only repeats what people say; the companion answers. So it has its own session,
// its own feed, and nothing here is added to the interpreter's conversation.
import { GptLiveSession } from './engine/gpt-live-session.js';
import { getSavedOpenAiKey } from './engine/auth.js';

const CAMERA_IDLE_MS = 60_000;
const CAMERA_ALONE_IDLE_MS = 180_000; // without a call the camera costs nothing by the minute
const CALL_IDLE_MS = 180_000;
const PHOTO_WIDTH = 1920;
const SEARCH_USD = 0.01; // one web search

/** Draws the camera picture of this moment, or a held photo (a canvas). '' when there is no picture yet. */
export function takePhoto(source, doc = document) {
  const width = source.videoWidth || source.width;
  if (!width) return '';
  const scale = Math.min(1, PHOTO_WIDTH / width);
  const canvas = doc.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round((source.videoHeight || source.height) * scale);
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.86);
}

/** Price of one answer of the delegated model, gpt-6-luna: $0.10 in and $0.50 out for a million tokens. */
export const backendCost = (usage) => ((usage?.input_tokens || 0) * 0.1 + (usage?.output_tokens || 0) * 0.5) / 1e6;

/** What to switch off after a silence. The camera costs more and shows more, so it goes first. */
export function idleStep(silentMs, cameraOn, inCall = true) {
  if (inCall && silentMs >= CALL_IDLE_MS) return 'end';
  if (cameraOn && silentMs >= (inCall ? CAMERA_IDLE_MS : CAMERA_ALONE_IDLE_MS)) return 'camera-off';
  return '';
}

export class Companion {
  /**
   * @param dom {{root, video, off, feed, intro, working}}
   * @param strings () => UI strings
   * @param getSnapshot () => {{me, other, langA, langB, gptVoice, speechEagerness, deviceId}}
   * @param showPhrase ({phrase, meaning}) => void opens the large card
   * @param onIdle (step) => void
   */
  constructor({ dom, strings, getSnapshot, showPhrase, onIdle, announce, getPhoto = () => null }) {
    this.dom = dom;
    this.getPhoto = getPhoto;
    this.strings = strings;
    this.getSnapshot = getSnapshot;
    this.showPhrase = showPhrase;
    this.announce = announce;
    this.line = null; // the answer or question that is being written
    this.lastActivity = 0;
    this.session = new GptLiveSession({
      getConfigSnapshot: () => ({ mode: 'companion', ...getSnapshot() }),
      onToolCall: (name, args) => this._runTool(name, args),
      keepCamera: true,
    });
    this.session.addEventListener('transcript', ({ detail }) => this._onTranscript(detail));
    this.session.addEventListener('working', ({ detail }) => {
      this.touch();
      const searching = detail.what === 'web-search';
      this._setWorking(searching ? this.strings().guideSearching : this.strings().guideThinking);
      if (searching) this.session.emit('work-cost', SEARCH_USD);
    });
    this.session.addEventListener('backend-usage', ({ detail }) => this.session.emit('work-cost', backendCost(detail)));
    this.session.addEventListener('camera-change', ({ detail }) => {
      this.touch();
      const stream = detail.enabled ? detail.stream : null;
      if (dom.video.srcObject !== stream) dom.video.srcObject = stream; // setting it again would restart a held picture
      dom.root.classList.toggle('has-camera', Boolean(detail.enabled));
      // Only the back camera shows the world the right way round. The front one is mirrored, as in a mirror.
      dom.video.classList.toggle('is-front', detail.facingMode === 'user');
    });
    this.session.addEventListener('status', ({ detail }) => {
      if (detail.state === 'CONNECTED') this.touch();
      if (detail.state === 'DISCONNECTED' || detail.state === 'ERROR') this.finishLine();
    });
    setInterval(() => {
      const inCall = !this.session.stopped;
      if (inCall && this.session.state !== 'CONNECTED') return;
      const step = idleStep(Date.now() - this.lastActivity, this.session.cameraEnabled, inCall);
      if (step) onIdle(step);
    }, 5000);
  }

  touch() {
    this.lastActivity = Date.now();
  }

  start() {
    return this.session.start();
  }

  /** A question that was tapped or typed. */
  ask(text) {
    if (!this.session.sendText(text)) return false;
    this.finishLine();
    this._write('question', text);
    this.finishLine();
    this.touch();
    return true;
  }

  finishLine() {
    if (this.line?.kind === 'answer') this.announce(this.line.text);
    this.line = null;
    this._setWorking('');
  }

  clear() {
    this.line = null;
    this.dom.feed.querySelectorAll('.guide-line').forEach((el) => el.remove());
    this.dom.intro.hidden = false;
  }

  _onTranscript({ kind, text, finished, boundary }) {
    if (kind === 'output') this.touch(); // the microphone also hears strangers, and they must not keep a paid call open
    const lineKind = kind === 'output' ? 'answer' : 'question';
    if (!boundary && text) {
      if (this.line?.kind !== lineKind) this.finishLine();
      if (lineKind === 'answer') this._setWorking('');
      this._write(lineKind, finished ? text : (this.line?.text || '') + text);
    }
    if (finished && this.line?.kind === lineKind) this.finishLine();
  }

  _write(kind, text) {
    if (!this.line) {
      const el = document.createElement('p');
      el.className = `guide-line is-${kind}`;
      this.dom.intro.hidden = true;
      this.dom.feed.insertBefore(el, this.dom.working);
      this.line = { kind, text: '', el };
    }
    this.line.text = text;
    this.line.el.textContent = text.trim();
    this._scroll();
  }

  _setWorking(text) {
    this.dom.working.textContent = text;
    this.dom.working.hidden = !text;
    if (text) this._scroll();
  }

  _scroll() {
    this.dom.feed.scrollTop = this.dom.feed.scrollHeight;
  }

  async _runTool(name, args) {
    this.touch();
    if (name === 'show_phrase') return this._phraseCard(args);
    if (name === 'read_photo') return this._readPhoto(args);
    throw new Error(`unknown tool ${name}`);
  }

  _phraseCard({ phrase, meaning }) {
    const text = String(phrase || '').trim();
    if (!text) throw new Error('the phrase is empty');
    this.finishLine();
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'guide-line guide-phrase';
    const main = Object.assign(document.createElement('b'), { textContent: text, lang: this.getSnapshot().langB });
    const sub = Object.assign(document.createElement('span'), { textContent: String(meaning || '') });
    card.append(main, sub);
    const open = () => this.showPhrase({ phrase: text, meaning: String(meaning || '') });
    card.addEventListener('click', open);
    this.dom.intro.hidden = true;
    this.dom.feed.insertBefore(card, this.dom.working);
    this._scroll();
    open();
    return 'The card is open on the screen now. Ask the traveler to show it.';
  }

  async _readPhoto({ question }) {
    const held = this.getPhoto(); // a photo that stays on the screen is the picture the traveler asks about
    if (!held && !this.session.cameraEnabled) return 'The camera is off. Ask the traveler to turn it on with the camera button.';
    const image = takePhoto(held || this.dom.video);
    if (!image) return 'The camera has no picture yet. Ask the traveler to wait a moment and try again.';
    this._setWorking(this.strings().guideReading);
    const key = getSavedOpenAiKey();
    const resp = await fetch('/api/openai/photo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { 'x-openai-key': key } : {}) },
      body: JSON.stringify({ image, question: String(question || '').slice(0, 1000) }),
      signal: AbortSignal.timeout(45_000), // the model waits for this answer, and the server stops at 40 s
    });
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(body.error || `HTTP ${resp.status}`);
    if (!body.text) throw new Error('the answer did not arrive'); // the connection can also die after the headers
    this.touch();
    this.session.emit('photo-cost', body.usage);
    return body.text;
  }
}
