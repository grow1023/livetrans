import { AudioRecorder } from './audio/recorder.js';
import {
  PcmPlayer,
  isAudibleBase64Pcm,
  loadPlaybackRateSetting,
  savePlaybackRateSetting,
} from './audio/player.js';
import { HalfDuplexGate, loadHalfDuplexSetting, saveHalfDuplexSetting } from './audio/half-duplex.js';
import { AdaptiveNoiseGate, loadNoiseGateSetting, saveNoiseGateSetting } from './audio/noise-gate.js';
import {
  appendHistoryTurn,
  clearHistory,
  formatHistoryMarkdown,
  loadHistory,
} from './history-store.js';
import { STARTER_PHRASES, fixedPhrase, getTravelCategories } from './travel-phrases.js';
import {
  getSavedApiKey,
  getSavedOpenAiKey,
  resolveSessionUrl,
} from './engine/auth.js';
import { createKeySheet } from './key-sheet.js';
import { LiveSession } from './engine/live-session.js';
import {
  DEFAULT_GPT_VOICE,
  GPT_LIVE_VOICES,
  GptLiveSession,
} from './engine/gpt-live-session.js';
import { DualSpeakerCoordinator } from './engine/dual-speaker.js';
import { CostTracker } from './engine/cost-tracker.js';
import { resolveRoute } from './engine/model-router.js';
import { BACKOFF_DELAYS_MS, JOURNEY_DELAYS_MS, NetworkRecoveryController } from './engine/network-recovery.js';
import { detectTextScriptLang, resolvePaneTarget } from './engine/lang-classifier.js';
import { WakeLockController } from './mobile/wake-lock.js';
import { PwaInstallController, isRunningStandalone } from './mobile/pwa-install.js';
import { getMotionIntensity, setMotionIntensity } from './motion/settings.js';
import { attachPullToClose, attachTabMark, changeText, confirmTap, showLoudness } from './motion/effects.js';
import { pickVoice, renderFlagElement } from './flags.js';
import {
  CONVO_LANGUAGES,
  DEFAULT_VOICE,
  POPULAR_CONVO_LANGUAGES,
  POPULAR_SIMUL_LANGUAGES,
  SIMUL_LANGUAGES,
  VOICES,
  toConvoLanguageCode,
  toSimulLanguageCode,
} from './languages.js';
import {
  GLOSSARY_ENABLED_KEY,
  GLOSSARY_ROUTING_KEY,
  TranscriptRewriter,
  loadGlossaryFromStorage,
  parseGlossaryCsv,
  saveGlossaryToStorage,
} from './glossary.js';
import {
  LANG_PICKED_KEY,
  SIMUL_DIR_KEY,
  TONE_KEY,
  UI_LANG_KEY,
  applyUiLanguage,
  detectBrowserUiLang,
  getStrings,
  resolveDefaultLanguagePair,
  resolveSimulTarget,
} from './locale-scaffold.js';
import { Companion } from './companion.js';
import { TextCamera } from './text-camera.js';
import { CameraTools, cameraNoticeCode } from './camera-tools.js';
import { loadRates } from './won.js';
import { emergencyCalls, moneyOf, splitBill } from './travel-kit.js';
import { FaceView, fitText } from './face-view.js';
import { classifyError, getNotice } from './notices.js';
import { languageName, withParticle } from './partner-strings.js';
import { layoutText } from './text-layout.js';
import { TurnView } from './turn-view.js';
import { clearSide, isNetworkFault, needsReconnect, resolveUiCase, splitSpeakers, uiCaseText, uiLook } from './ui-state.js';

const SIMUL_KEY = 'live-translator.simul';
const GUIDE_SEEN_KEY = 'live-translator.cameraSeen';
const HOLD_KEY = 'live-translator.hold';
const MUTED_KEY = 'live-translator.muted';
const SOURCE_LANG_KEY = 'live-translator.sourceLang';
const TARGET_LANG_KEY = 'live-translator.targetLang';
const VOICE_KEY = 'live-translator.voice';
const MIC_DEVICE_KEY = 'live-translator.micDeviceId';
const SPEAKER_DEVICE_KEY = 'live-translator.speakerDeviceId';
const ENGINE_KEY = 'live-translator.mainEngine'; // a new name, because GPT-Live became the main engine on 2026-12-23
const GPT_VOICE_KEY = 'live-translator.gptVoice';
const EAGERNESS_KEY = 'live-translator.speechEagerness';

const $ = (sel) => document.querySelector(sel);

const app = $('.app');
const feed = $('#messages');
const statusText = $('#statusText');
const activeModelBadge = $('#activeModelBadge');
const mainButton = $('#startAudioButton');
const simulToggle = $('#simulToggle');
const pttToggle = $('#pttToggle');
const sourceLangInput = $('#sourceLang');
const targetLangInput = $('#targetLang');
const swapLangBtn = $('#swapLangBtn');
const talkButtons = { A: $('#speakerABtn'), B: $('#speakerBBtn') };
const simulDirectionBar = $('#simulDirectionBar');
const moreSheet = $('#moreSheet');
const phraseSheet = $('#phraseSheet');
const showCard = $('#showCardOverlay');

function safeGet(key, fallback) {
  try {
    const val = localStorage.getItem(key);
    return val === null ? fallback : val;
  } catch {
    return fallback;
  }
}

function safeSet(key, val) {
  try {
    localStorage.setItem(key, val);
  } catch {}
}

let uiLangPref = safeGet(UI_LANG_KEY, 'auto');
let uiLang = uiLangPref === 'auto' ? detectBrowserUiLang() : uiLangPref;
let faceOpen = false; // the app always opens in the conversation view
let guideOpen = false; // the travel companion, see companion.js
let tonePref = safeGet(TONE_KEY, 'polite') || 'polite';

const geminiChosen = safeGet(ENGINE_KEY, 'gpt-live') === 'gemini'; // hold to talk and simultaneous need Gemini
let simulMode = geminiChosen && safeGet(SIMUL_KEY, 'false') === 'true';
let simulDirection = safeGet(SIMUL_DIR_KEY, 'speak') === 'listen' ? 'listen' : 'speak';

const defaultPair = resolveDefaultLanguagePair();
const userPickedLang = safeGet(LANG_PICKED_KEY, 'false') === 'true';
let initialSource = safeGet(SOURCE_LANG_KEY, defaultPair.myLang) || defaultPair.myLang;
let initialTarget = safeGet(TARGET_LANG_KEY, defaultPair.partnerLang) || defaultPair.partnerLang;
if (!userPickedLang && uiLang === 'ko' && initialSource === 'en' && initialTarget === 'ko') {
  initialSource = defaultPair.myLang;
  initialTarget = defaultPair.partnerLang;
}
sourceLangInput.value = initialSource;
targetLangInput.value = initialTarget;
let partnerLangMemory = initialTarget !== initialSource ? initialTarget : defaultPair.partnerLang;

let pttMode = geminiChosen && !simulMode && safeGet(HOLD_KEY, 'false') === 'true';
let micActive = false;
let micMuted = false;
let outputMuted = safeGet(MUTED_KEY, 'false') === 'true';
let pttHolding = false;
let pttHoldSpeaker = null;
let faceSpeaker = null; // who talks in the face-to-face view with GPT-Live, which has one shared microphone

// Facts behind the one screen state, see ui-state.js
let blockingError = '';
let starting = false;
let retrying = false;
let askingMic = false;
let wasConnected = false;
let currentRun = null; // the start that is in progress: { action, listens }
let lastAction = null;
let textOnly = false; // the session was opened for a typed phrase, the microphone was never asked for
let pendingText = '';
let notice = null;
let askTimer = 0;
let drainTimer = 0;
let textTimer = 0;
let releaseTimer = 0;
let stableTimer = 0;
let lockTimer = 0;
let lastUse = Date.now(); // a word, a translation or a tap
let micPermission = null;
let speech = null; // a translation that the phone reads aloud: { turn, stop, micWasOpen }

let serverConfig = {
  model: 'gemini-4-live-translate',
  liveModel: 'gemini-4-live',
  openaiLiveModel: 'gpt-live-1.2',
  mock: false,
  hasKey: false,
  hasOpenAiKey: false,
};
let activeEngine = safeGet(ENGINE_KEY, 'gpt-live') === 'gemini' ? 'gemini' : 'gpt-live';
let gptVoicePref = safeGet(GPT_VOICE_KEY, DEFAULT_GPT_VOICE) || DEFAULT_GPT_VOICE;
let speechEagernessPref = safeGet(EAGERNESS_KEY, 'medium') || 'medium';

let glossaryPairs = loadGlossaryFromStorage();
let glossaryEnabled = safeGet(GLOSSARY_ENABLED_KEY, 'true') !== 'false';
let glossaryRoutingMode = safeGet(GLOSSARY_ROUTING_KEY, 'translate-first');

const recorder = new AudioRecorder();
const player = new PcmPlayer();
const costTracker = new CostTracker();
const halfDuplexGate = new HalfDuplexGate({ guardMs: 350, enabled: loadHalfDuplexSetting(), alwaysEnforce: true });
const noiseGate = new AdaptiveNoiseGate({ threshold: 0.003, hangoverMs: 600, enabled: loadNoiseGateSetting() });
const wakeLock = new WakeLockController();
const pwaInstall = new PwaInstallController();
let motionIntensityPref = setMotionIntensity(getMotionIntensity());
let phraseTabMark = null;
const overlayChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('live-translator') : null;

/** The open text of one microphone. Face to face with Gemini each person has a session, and they can overlap. */
const makeRewriter = () => new TranscriptRewriter(glossaryEnabled ? (glossaryPairs || []) : []);
const makeTexts = () => ({ input: '', inputHead: '', output: '', shown: '', rewriter: makeRewriter() });
let openTexts = {};
function clearTexts() {
  openTexts = { shared: makeTexts(), A: makeTexts(), B: makeTexts() };
}
clearTexts();
function clearRewriters() {
  for (const texts of Object.values(openTexts)) texts.rewriter = makeRewriter();
}
let currentTurnPane = null;
let lastNonZeroRmsAt = 0;
let silentMicHintShown = false;
let wasGuarded = false;
let playbackRate = loadPlaybackRateSetting();
let historyTurns = loadHistory();
let activePhraseCat = 'food';
let cardTurn = null;
player.setPlaybackRate(playbackRate);

const t = () => getStrings(uiLang);
const pair = () => ({ langA: sourceLangInput.value, langB: targetLangInput.value });
const nameOf = (code, reader = uiLang) => languageName(code, reader);

function getConfigSnapshot() {
  const voice = $('#voiceSelect')?.value ?? safeGet(VOICE_KEY, DEFAULT_VOICE);
  return {
    mode: simulMode ? 'simul' : 'conversation',
    sourceLang: sourceLangInput.value,
    targetLang: targetLangInput.value,
    voice,
    gptVoice: $('#gptVoiceSelect')?.value || gptVoicePref,
    speechEagerness: $('#eagernessSelect')?.value || speechEagernessPref,
    deviceId: $('#audioInputSelect')?.value || safeGet(MIC_DEVICE_KEY, ''),
    tone: tonePref,
    glossary: glossaryEnabled ? (glossaryPairs || []) : [],
    glossaryEnabled,
    glossaryRoutingMode,
    translateModel: serverConfig.model,
    liveModel: serverConfig.liveModel,
    echoTargetLanguage: false,
  };
}

function updateActiveModelBadge(overrideModel = '') {
  if (activeEngine === 'gpt-live') {
    activeModelBadge.textContent = overrideModel || serverConfig.openaiLiveModel || 'gpt-live-1.2';
    activeModelBadge.title = gptSession.cameraEnabled
      ? 'GPT-Live 1.2 (WebRTC · Audio + Camera · $0.07/min)'
      : 'GPT-Live 1.2 (WebRTC · Audio · $0.05/min)';
    return;
  }
  if (dualSpeaker.isActive) {
    activeModelBadge.textContent = serverConfig.model || 'gemini-4-live-translate';
    activeModelBadge.title = `Dual Speaker (${dualSpeaker.activeSpeaker}): strict 1-way lock`;
    return;
  }
  const route = resolveRoute(getConfigSnapshot());
  activeModelBadge.textContent = overrideModel ? overrideModel.replace(/^models\//, '') : route.model;
  activeModelBadge.title = `Route: ${route.reason}`;
}

const session = new LiveSession({
  getUrl: () => resolveSessionUrl({ mock: serverConfig.mock }),
  getConfigSnapshot,
});

const dualSpeaker = new DualSpeakerCoordinator({
  getUrl: () => resolveSessionUrl({ mock: serverConfig.mock }),
  getPairSnapshot: getConfigSnapshot,
});

const gptSession = new GptLiveSession({
  getConfigSnapshot,
});

const networkRecovery = new NetworkRecoveryController({
  delaysMs: JOURNEY_DELAYS_MS,
  onReconnect: async () => {
    const call = webRtcCall();
    if (call) {
      if (needsReconnect(call)) await call.restart();
    } else if (dualSpeaker.isActive && dualSpeaker.activeSession?.state === 'ERROR') {
      await dualSpeaker.activeSession.connect();
    } else if (!session.stopped && session.state === 'ERROR') {
      await session.connect();
    }
  },
});

/** The WebRTC session of this view, or null with Gemini. */
const webRtcCall = () => (guideOpen ? guide.session : activeEngine === 'gpt-live' ? gptSession : null);

const isLive = () => (guideOpen ? !guide.session.stopped : activeEngine === 'gpt-live'
  ? !gptSession.stopped
  : !session.stopped || !dualSpeaker.sessions.A.stopped || !dualSpeaker.sessions.B.stopped);

function currentEngine() {
  if (guideOpen) return guide.session;
  if (activeEngine === 'gpt-live') return gptSession;
  return dualSpeaker.activeSession || (session.stopped ? dualSpeaker.sessions.A.stopped ? dualSpeaker.sessions.B : dualSpeaker.sessions.A : session);
}

function isHearing() {
  if (guideOpen) return !guide.session.stopped && !guide.session.micMuted;
  if (activeEngine === 'gpt-live') return !gptSession.stopped && !gptSession.micMuted;
  if (!recorder.running) return false;
  if (dualSpeaker.isActive) return true;
  if (session.stopped) return false;
  return pttMode ? pttHolding : micActive && !micMuted;
}

/**
 * Closes the microphone while the translation is heard. A phone speaker is loud enough to be heard by its own
 * microphone: the model then takes the translation for new speech, stops itself, and translates its own words forever.
 * One-way sessions (simultaneous, face to face) translate while the person still speaks, so they stay open.
 */
function isEchoGuarded() {
  if (webRtcCall()) return false; // WebRTC removes the echo itself
  if (speech) return true;
  const oneWay = simulMode || dualSpeaker.isActive;
  return (pttMode || !oneWay) && halfDuplexGate.shouldMuteMic(player, { pttMode });
}

/* ---------- one state for the whole screen ---------- */

let labelSpeaker = null;
let labelSince = 0;

/** Keeps the name in the listening label for a moment, so noise does not make it flicker. */
function steadySpeaker() {
  const now = Date.now();
  if (currentTurnPane !== labelSpeaker && now - labelSince > 1200) {
    labelSpeaker = currentTurnPane;
    labelSince = now;
  }
  return labelSpeaker;
}

const activeTalker = () => (guideOpen ? null : activeEngine === 'gpt-live' ? faceSpeaker : dualSpeaker.activeSpeaker);

function getUiCase() {
  return resolveUiCase({
    error: blockingError,
    online: navigator.onLine,
    connection: currentEngine().state,
    live: isLive() && !textOnly,
    starting: starting || (retrying && !wasConnected),
    askingMic,
    retrying: retrying && wasConnected,
    hearing: isHearing() || Boolean(speech?.micWasOpen),
    playing: isEchoGuarded() || Boolean(speech),
    holdMode: pttMode,
    holding: pttHolding || Boolean(pttHoldSpeaker),
    simul: simulMode,
    speaker: guideOpen ? null : activeTalker() || steadySpeaker(),
    guide: guideOpen,
  });
}

function setIcon(root, name) {
  const use = root.querySelector('.ic use');
  if (use.getAttribute('href') !== `#i-${name}`) use.setAttribute('href', `#i-${name}`);
}

function renderUi() {
  const uiCase = getUiCase();
  const look = uiLook(uiCase);
  const text = uiCaseText(uiCase, uiLang);
  document.body.dataset.ui = look;
  if (statusText.textContent !== text.status) changeText(statusText, text.status);
  for (const [el, value] of [[$('#micBtnLabel'), text.label], [$('#micBtnSub'), text.sub]]) {
    if (el.textContent !== value) el.textContent = value;
  }
  setIcon(mainButton, { error: 'mic-off', playing: 'sound' }[look] || 'mic');
  mainButton.classList.toggle('is-hold', pttMode);
  mainButton.setAttribute('aria-busy', String(look === 'connecting'));
  mainButton.setAttribute('aria-disabled', String(uiCase === 'offline'));
  $('#stopSessionButton').hidden = !isLive() || textOnly;
  $('#guideBtn').hidden = guideOpen; // one tap to the camera from every state
  $('#guideCameraBtn').disabled = guideOpen && look === 'connecting';
  for (const side of ['A', 'B']) setIcon(talkButtons[side], look === 'error' ? 'mic-off' : 'mic');
  faceView.render({ uiCase, activeSpeaker: activeTalker() || pttHoldSpeaker, holdMode: pttMode });
  if (look !== 'listening') updateMicMeter(0);
}

/* ---------- notice bar: every failure is visible here ---------- */

const hasNoKey = () => !hasKeyFor('gemini') && !hasKeyFor('gpt-live');

const noticeFor = (code) => ({
  ...getNotice(code, uiLang, {
    key: guideOpen || activeEngine === 'gpt-live' ? 'OpenAI API' : 'Gemini API',
    installed: isRunningStandalone(),
  }),
  ...(code === 'key-missing' && !guideOpen && hasNoKey() ? { hint: t().keysNeededText } : {}), // either key will do
});

/** `again` opens the same camera once more. */
function showCameraNotice(err, again) {
  showNotice({ ...noticeFor(cameraNoticeCode(err)), code: 'camera', onAction: again });
}

/** Says one thing to a screen reader. The feed itself is silent, because it changes with every word. */
function announce(text, lang = uiLang) {
  const el = $('#announcer');
  el.lang = lang;
  el.textContent = '';
  requestAnimationFrame(() => {
    el.textContent = text;
  });
}

/** A control that hides itself must not drop the keyboard focus. */
function keepFocus(hiding) {
  if (hiding.contains(document.activeElement)) (faceOpen ? talkButtons.A : mainButton).focus();
}

function renderNotice() {
  const bar = $('#retryToast');
  if (!notice) keepFocus(bar);
  bar.hidden = !notice;
  if (!notice) return;
  $('#retryToastTitle').textContent = notice.title;
  $('#retryToastMsg').textContent = notice.hint;
  $('#retryNowBtn').textContent = notice.label || (notice.action === 'retry' ? t().retryBtn : notice.action === 'settings' ? (notice.code.startsWith('key-') ? t().keysAddBtn : t().openSettingsBtn) : notice.action === 'login' ? t().loginBtn : t().closeBtn);
  $('#dismissRetryToast').hidden = !notice.action;
}

function showNotice(next) {
  if (notice?.blocking && !next.blocking) return; // a failure has priority
  notice = next;
  renderNotice();
}

function hideNotice(code) {
  if (!notice || (code && notice.code !== code)) return;
  notice = null;
  renderNotice();
}

function clearFailure() {
  blockingError = '';
  if (notice?.blocking) hideNotice();
}

/* ---------- the other engine takes over when one fails ---------- */

const BACKUP_CODES = new Set(['server', 'busy', 'unknown', 'key-missing', 'key-rejected']);
let backup = null; // {mode, code, from} while the other engine stands in. The next session starts with the chosen one again.
const ENGINE_NAMES = { gemini: 'Gemini', 'gpt-live': 'GPT-Live' };

/** Of this browser or of the server. */
const hasKeyFor = (engine) => Boolean(engine === 'gemini' ? serverConfig.hasKey || getSavedApiKey() : serverConfig.hasOpenAiKey || getSavedOpenAiKey());

/** With a key for only one service the app uses that one. The choice of the traveler stays saved for the day with both keys. */
function fitEngine() {
  if (!configLoaded || backup || isLive() || currentRun) return;
  const chosen = safeGet(ENGINE_KEY, 'gpt-live') === 'gemini' ? 'gemini' : 'gpt-live';
  const other = chosen === 'gemini' ? 'gpt-live' : 'gemini';
  const next = !hasKeyFor(chosen) && hasKeyFor(other) ? other : chosen;
  if (next === activeEngine) return;
  if (next === 'gemini' && gptSession.cameraEnabled) void gptSession.setCameraEnabled(false); // its button goes away
  activeEngine = next;
  if (next === 'gpt-live' && (pttMode || simulMode)) setListenMode('auto', { keep: true });
  renderEngineUi();
  renderUi();
}

function startBackup(code) {
  const from = activeEngine;
  const other = from === 'gemini' ? 'gpt-live' : 'gemini';
  if (backup || guideOpen || !hasKeyFor(other) || !navigator.onLine || !BACKUP_CODES.has(code)) return false;
  const action = lastAction?.resend || lastAction || startListening;
  const mode = simulMode ? 'simul' : pttMode ? 'hold' : 'auto';
  // The microphone opens by itself only when it was open. GPT-Live does not know "hold", so that mode waits for a tap.
  // Face to face, the traveler presses the button of the speaker again.
  const typed = textOnly || Boolean(currentRun && !currentRun.listens);
  const goOn = typed || (mode === 'auto' && !(faceOpen && other === 'gemini') && (Boolean(currentRun?.listens) || isHearing()));
  finishTurn(); // half a sentence of one engine must not join the first one of the other
  stopEngines();
  if (mode !== 'auto') setListenMode('auto', { keep: true });
  backup = { mode, code, from };
  activeEngine = other; // not saved: the choice of the traveler stays
  renderEngineUi();
  if (goOn) void run(action, { listens: !typed });
  const names = [ENGINE_NAMES[from], ENGINE_NAMES[other]];
  showNotice({ code: 'backup', title: t().backupTitle(names[1]), hint: goOn ? t().backupText(...names) : t().backupTapText(...names), action: null });
  renderUi();
  return true;
}

function leaveBackup() {
  if (!backup) return;
  const { mode, from } = backup;
  backup = null;
  activeEngine = from;
  hideNotice('backup');
  if (mode !== 'auto') setListenMode(mode, { keep: true });
  renderEngineUi();
}

/** Stops everything and tells the user what happened. The conversation stays on screen. `alone`: the other engine would fail too. */
function fail(err, { alone = false } = {}) {
  let code = typeof err === 'string' ? err : classifyError(err);
  if (!alone && startBackup(code)) return;
  // The chosen engine failed only for a moment. The next try uses it again, so a bad key of the other one must not send anyone to Settings.
  if (backup && code.startsWith('key-') && !backup.code.startsWith('key-')) code = backup.code;
  const again = code === 'mic-denied' && deniedBefore;
  deniedBefore = code === 'mic-denied';
  finishTurn(); // old text must not join the next session
  stopEngines();
  const next = noticeFor(code); // after the stop, because it names the key of the chosen engine
  blockingError = code;
  showNotice({ ...next, hint: again ? (isRunningStandalone() ? t().stillDeniedApp : t().stillDenied) : next.hint, blocking: true });
  renderUi();
}
let deniedBefore = false;

$('#retryNowBtn').addEventListener('click', () => {
  if (notice?.onAction) {
    const { onAction } = notice;
    hideNotice();
    onAction();
  } else if (notice?.action === 'retry') retry();
  else if (notice?.action === 'login') openLogin();
  else if (notice?.action === 'settings') openBlockedSettings();
  else hideNotice();
});
$('#dismissRetryToast').addEventListener('click', () => hideNotice());

void navigator.permissions?.query?.({ name: 'microphone' }).then((status) => {
  micPermission = status;
  status.addEventListener('change', () => {
    if (status.state === 'granted' && blockingError === 'mic-denied') {
      clearFailure();
      renderUi();
    }
  });
}).catch(() => { /* this browser cannot report the permission */ });

/* ---------- start, pause, end ---------- */

/** The server refuses without a login. Only Gemini with a key of this browser goes on without it. */
const isLoginMissing = () => serverConfig.loginRequired && !(activeEngine === 'gemini' && !guideOpen && getSavedApiKey());

/** What the button needs is known only after the settings of the server have arrived. */
const isKeyMissing = () => configLoaded && !hasKeyFor(guideOpen ? 'gpt-live' : activeEngine);

/**
 * Runs a start action and shows "connecting" until it is done.
 * Only the newest run may change the screen. An older one ends without a trace.
 */
async function run(action, { listens = true } = {}) {
  const me = { listens };
  settleDrain();
  stopSpeech();
  hideNotice('idle');
  lastUse = Date.now();
  currentRun = me;
  lastAction = action;
  clearFailure();
  if (isLoginMissing()) { // before the microphone is asked for
    fail(new Error('login required'));
    openLogin();
    return;
  }
  if (isKeyMissing()) {
    fail(new Error('no API key')); // the other service takes over when it has a key
    if (blockingError === 'key-missing') openBlockedSettings();
    return;
  }
  starting = true;
  retrying = false;
  networkRecovery.setSessionActive(true);
  void wakeLock.acquire();
  renderUi();
  try {
    await action(() => currentRun !== me);
  } catch (err) {
    if (currentRun === me) fail(err);
  } finally {
    if (currentRun === me) {
      currentRun = null;
      starting = false;
      renderUi();
    }
  }
}

function retry() {
  mainButton.focus({ preventScroll: true });
  void run(lastAction?.resend || lastAction || startListening);
}

function stopEngines() {
  stopSpeech();
  currentRun = null;
  starting = false;
  retrying = false;
  wasConnected = false;
  textOnly = false;
  pendingText = '';
  pttHolding = false;
  pttHoldSpeaker = null;
  faceSpeaker = null;
  micMuted = false;
  micActive = false;
  askingMic = false;
  clearTimeout(askTimer);
  clearTimeout(textTimer);
  clearTimeout(stableTimer);
  clearTimeout(lockTimer);
  lockTimer = 0;
  noiseGate.reset();
  session.stop();
  gptSession.stop();
  guide.session.stop();
  dualSpeaker.stopAll();
  networkRecovery.setSessionActive(false);
  leaveBackup();
  costTracker.stopSession();
  releaseWakeLock();
  void recorder.stop(); // the browser's microphone sign goes off too
  void player.suspend();
}

function releaseWakeLock() {
  if (!guideOpen || !guide.session.cameraEnabled) void wakeLock.release(); // the camera may still be in use
}

const LOCK_WITHOUT_LINK_MS = 150_000;

/** A dark phone cannot reconnect, so the screen stays on for a while, but not until the battery is empty. */
function keepScreenForReconnect() {
  lockTimer ||= setTimeout(releaseWakeLock, LOCK_WITHOUT_LINK_MS);
}

function keepScreenOn() {
  clearTimeout(lockTimer);
  lockTimer = 0;
  if (isHearing() || textOnly || faceOpen) void wakeLock.acquire(); // not while the traveler has paused it
}

const DRAIN_MS = 1700; // a stopped session still delivers the end of its sentence

/** Closes the text of a stopped session. */
function settleDrain() {
  if (!drainTimer) return;
  clearTimeout(drainTimer);
  drainTimer = 0;
  finishTurn();
}

function endSession() {
  keepFocus($('#stopSessionButton'));
  stopEngines();
  clearTimeout(drainTimer);
  drainTimer = setTimeout(settleDrain, DRAIN_MS);
  clearFailure();
  hideNotice('mic-silent');
  hideNotice('sound');
  fitEngine(); // a key may have come or gone during the talk
  renderUi();
}

/** Nobody has used the paid session for minutes. */
function endForgotten() {
  endSession();
  showNotice({ code: 'idle', title: t().idleTitle, hint: t().idleText, action: null });
}

/** A start in progress belongs to the view and the mode where it was pressed. */
function cancelStart() {
  if (currentRun?.listens) endSession();
}

/** A permission question can stay open for long. Say what to do instead of "connecting". */
function expectMicQuestion() {
  micAnswered();
  if (micPermission?.state === 'granted') return;
  askTimer = setTimeout(() => {
    askingMic = true;
    renderUi();
  }, 600);
}

function micAnswered() {
  clearTimeout(askTimer);
  if (!askingMic) return;
  askingMic = false;
  renderUi();
}

const wokenAt = {};
/**
 * The functions on the server sleep after some minutes. GET wakes them and costs nothing. The one for photos wakes with the
 * app and not with the camera: in real use it was asleep almost every time, and the camera is used most.
 */
function wakeServer() {
  for (const url of ['/api/camera-text', ...(activeEngine === 'gpt-live' ? ['/api/openai/session'] : [])]) {
    if (Date.now() - (wokenAt[url] || 0) < 240_000) continue;
    wokenAt[url] = Date.now();
    void fetch(url).catch(() => { wokenAt[url] = 0; }); // without a signal the next step tries again
  }
}

async function startListening(isOld = () => false) {
  clearTimeout(textTimer);
  textOnly = false;
  const call = webRtcCall();
  if (call) {
    void openPlayer().catch(() => {}); // only a tap may start the sound, and Gemini needs it when it takes over
    wakeServer();
    call.setMicMuted(false);
    call.setOutputMuted(outputMuted);
    call.setPlaybackRate(playbackRate);
    expectMicQuestion();
    try {
      await (guideOpen ? guide.start() : gptSession.start());
    } finally {
      if (!isOld()) micAnswered();
    }
    if (!guideOpen) void populateAudioDevices();
    return;
  }
  if (dualSpeaker.isActive) dualSpeaker.stopAll();
  micMuted = false;
  await ensureMicRunning();
  if (isOld()) return;
  micActive = true;
  await (session.stopped ? session.start() : session.connect());
}

function setPaused(paused) {
  stopSpeech();
  lastUse = Date.now();
  micMuted = paused;
  if (paused && dualSpeaker.isActive) dualSpeaker.deactivate();
  if (guideOpen) guide.session.setMicMuted(paused);
  else if (activeEngine === 'gpt-live') gptSession.setMicMuted(paused);
  else if (paused) session.endUtterance(); // else the server waits for the rest of the sentence
  if (paused) releaseWakeLock();
  else {
    void wakeLock.acquire();
    void resumeSound();
  }
  renderUi();
}

function onMainButton() {
  const uiCase = getUiCase();
  // In hold mode a click is only the end of a press. It must not cancel the start of that press.
  if (pttMode && uiLook(uiCase) !== 'error') return;
  switch (uiCase) {
    case 'offline':
      return;
    case 'needsLogin':
      openLogin();
      return;
    case 'askingMic':
    case 'connecting':
    case 'reconnecting':
      endSession();
      return;
    case 'listening':
    case 'listeningMe':
    case 'listeningPartner':
      setPaused(true);
      return;
    case 'playing':
      stopSpeech();
      player.flush(); // stop the voice and listen at once
      renderUi();
      return;
    case 'needsSettings':
    case 'needsKey':
      openBlockedSettings();
      return;
    case 'micOff':
    case 'serverOff':
      retry();
      return;
    case 'paused':
      if (guideOpen || activeEngine === 'gpt-live' || (!session.stopped && recorder.running && micActive)) {
        void player.resume();
        setPaused(false);
        return;
      }
      void run(startListening);
      return;
    default:
      void run(startListening);
  }
}

mainButton.addEventListener('click', onMainButton);
$('#stopSessionButton').addEventListener('click', endSession);

async function ensureMicRunning() {
  await recorder.resume();
  await player.resume();
  if (!recorder.running) {
    const micId = $('#audioInputSelect')?.value || safeGet(MIC_DEVICE_KEY, '');
    await openPlayer();
    lastNonZeroRmsAt = Date.now();
    silentMicHintShown = false;
    expectMicQuestion();
    try {
      await recorder.start({
        deviceId: micId,
        onChunk: (pcm, rms, ms) => {
          const trackMicHealth = (sending) => {
            if (!sending) {
              lastNonZeroRmsAt = Date.now();
              return;
            }
            if (rms > 0.001) {
              lastNonZeroRmsAt = Date.now();
              if (silentMicHintShown) hideNotice('mic-silent');
            } else if (!silentMicHintShown && Date.now() - lastNonZeroRmsAt > 5000) {
              silentMicHintShown = true;
              showNotice(noticeFor('mic-silent'));
            }
          };
          const gateChunk = () => {
            const guarded = isEchoGuarded();
          if (guarded !== wasGuarded) {
            wasGuarded = guarded;
            renderUi();
          }
          const gated = guarded || !noiseGate.shouldPass(rms, ms);
            return gated ? { buf: new ArrayBuffer(pcm.byteLength), level: 0 } : { buf: pcm, level: rms };
          };
          if (dualSpeaker.isActive) {
            trackMicHealth(true);
            updateMicMeter(rms);
            const { buf, level } = gateChunk();
            dualSpeaker.pushAudio(buf, level, ms);
            return;
          }
          const canSend = pttMode ? pttHolding : (micActive && !micMuted && !session.stopped);
          if (!canSend) {
            trackMicHealth(false);
            updateMicMeter(0);
            return;
          }
          trackMicHealth(true);
          updateMicMeter(rms);
          const { buf, level } = gateChunk();
          session.pushAudio(buf, level, ms);
        },
      });
    } finally {
      micAnswered();
    }
    void player.resume(); // iOS stops the sound when the microphone opens
    void populateAudioDevices();
  }
}

/** Opens the player on the chosen speaker. */
function openPlayer() {
  const speakerId = $('#audioOutputSelect').value || safeGet(SPEAKER_DEVICE_KEY, '');
  return player.init(speakerId ? [speakerId] : []);
}

recorder.addEventListener('ended', () => {
  if (isLive()) fail('mic-missing');
});

/** The browser may want a tap before it plays the voice of a call again. */
async function resumeSound() {
  const call = webRtcCall();
  if (!call || await call.resumeMedia()) hideNotice('sound');
  else showSoundBlocked();
}

function showSoundBlocked() {
  showNotice({ code: 'sound', title: t().soundTitle, hint: t().soundText, label: t().soundOnBtn, action: 'retry', onAction: () => void resumeSound() });
}

async function reviveCamera() {
  const { cameraEnabled } = guideOpen ? guide.session : gptSession;
  if (!cameraEnabled || (guideOpen && textCamera.frozen)) return;
  try {
    await (guideOpen ? guide.session : gptSession).reviveCamera();
    void $(guideOpen ? '#guideVideo' : '#cameraPreviewVideo').play()?.catch(() => {});
    cameraTools.refresh();
  } catch (err) {
    showCameraNotice(err, openCameraAgain);
  }
}

const BACK_MS = 1000; // the phone gives the microphone and the camera back a moment after the page
let backTimer = 0;

// Coming back from a call, another app or the lock screen: the browser has stopped the sound.
document.addEventListener('visibilitychange', () => {
  clearTimeout(backTimer);
  if (document.visibilityState !== 'visible') return;
  backTimer = setTimeout(() => {
    void reviveCamera();
    const call = webRtcCall();
    if (!call || call.stopped) return;
    if (call.micLost && !textOnly) {
      hideNotice('mic-silent');
      void call.restart();
    } else void resumeSound();
  }, BACK_MS);
  wakeServer();
  if (!isLive()) return;
  void player.resume();
  void recorder.resume();
});

/* ---------- network ---------- */

networkRecovery.addEventListener('offline', () => {
  keepScreenForReconnect();
  showNotice({ ...noticeFor('offline'), blocking: true });
  renderUi();
});
networkRecovery.addEventListener('online-reconnect', () => {
  keepScreenOn();
  hideNotice('offline');
  renderUi();
});
networkRecovery.addEventListener('retries-exhausted', ({ detail }) => fail('server', { alone: isNetworkFault(detail.reason) }));
for (const ev of ['online', 'offline']) {
  window.addEventListener(ev, () => {
    if (ev === 'online') {
      hideNotice('offline');
      if (textCamera.held && textCamera.state === 'failed') { // the live view tries again by itself
        hideNotice('cam-text');
        textCamera.retry();
      }
      void loadConfig();
    }
    renderUi();
  });
}

const STABLE_MS = 20_000; // a service that opens a paid session and closes it again must not look repaired
const FORGOTTEN_MS = 600_000;

function onEngineStatus({ detail }) {
  if (detail.speaker && detail.speaker !== dualSpeaker.activeSpeaker) {
    renderUi();
    return;
  }
  if (detail.state === 'CONNECTED') {
    wasConnected = true;
    retrying = false;
    clearFailure();
    deniedBefore = false;
    if (backup && notice?.code === 'backup') showNotice({ ...notice, hint: t().backupText(ENGINE_NAMES[backup.from], ENGINE_NAMES[activeEngine]) });
    updateActiveModelBadge(detail.message.replace(/^models\//, ''));
    costTracker.startSession();
    networkRecovery.setSessionActive(true);
    clearTimeout(stableTimer);
    stableTimer = setTimeout(() => networkRecovery.reset(), STABLE_MS);
    keepScreenOn();
    if (!configLoaded) void loadConfig();
    flushText();
  } else if (detail.state === 'ERROR') {
    clearTimeout(stableTimer);
    keepScreenForReconnect();
    const code = classifyError(detail.message || 'connection error');
    if (['server', 'unknown', 'offline'].includes(code)) {
      if (Date.now() - lastUse > FORGOTTEN_MS) {
        endForgotten();
        return;
      }
      if (textOnly && !keepTypedText()) return;
      if (!pendingText) finishTurn(); // half a sentence must not join the first one after the reconnect
      // One retry is enough while the other engine can take over. Without a signal that one cannot be reached either.
      if (networkRecovery.attempts >= 1 && !isNetworkFault(detail.message) && startBackup(code)) return;
      if (!wasConnected && networkRecovery.attempts >= BACKOFF_DELAYS_MS.length) { // a talk waits for the signal, a first start tells soon
        fail(code, { alone: isNetworkFault(detail.message) });
        return;
      }
      retrying = true;
      networkRecovery.scheduleRetry(detail.message);
    } else {
      fail(code);
    }
  }
  renderUi();
}

/* ---------- conversation ---------- */

function actionButton(icon, label, onClick, className = '') {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `act ${className}`.trim();
  btn.innerHTML = `<svg class="ic" aria-hidden="true"><use href="#i-${icon}"/></svg><span></span>`;
  btn.lastElementChild.textContent = label;
  btn.addEventListener('click', () => onClick(btn));
  return btn;
}

/** Shows a short result in a button, then its normal label again. */
function flashLabel(btn, text, ms = 1500) {
  const span = btn.querySelector('span');
  if (!btn.dataset.label) btn.dataset.label = span.textContent;
  span.textContent = text;
  announce(text);
  clearTimeout(btn.flashTimer);
  btn.flashTimer = setTimeout(() => {
    span.textContent = btn.dataset.label;
    delete btn.dataset.label;
  }, ms);
}

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    confirmTap(btn);
    flashLabel(btn, t().copiedBtn);
  } catch {
    showCard.close();
    showNotice(noticeFor('copy'));
  }
}

let playingTimer = 0;
function markPlaying(turn) {
  clearInterval(playingTimer);
  feed.querySelector('.is-playing')?.classList.remove('is-playing');
  turn.dom.el.classList.add('is-playing');
  playingTimer = setInterval(() => {
    if (player.isPlaying() || speech?.turn === turn) return;
    clearInterval(playingTimer);
    turn.dom.el.classList.remove('is-playing');
  }, 300);
}

let voices = []; // of the phone. Some browsers know them only after a moment
const outputLang = (turn) => (turn.pane === 'A' ? turn.langB : turn.langA);
const canReplay = (turn) => turn.chunks.length > 0 || Boolean(pickVoice(voices, outputLang(turn)));

/** Ends the reading aloud and opens the microphone again when it was open. */
function stopSpeech() {
  if (!speech) return;
  const { micWasOpen, call, timer } = speech;
  speech = null;
  clearTimeout(timer);
  speechSynthesis.cancel();
  if (micWasOpen) call.setMicMuted(false);
  renderUi();
}

/** GPT-Live leaves no sound behind, so the phone reads the translation. The interpreter must not hear and translate it. */
function speak(turn) {
  stopSpeech();
  const lang = outputLang(turn);
  const words = new SpeechSynthesisUtterance(turn.output);
  Object.assign(words, { voice: pickVoice(voices, lang), lang, rate: playbackRate });
  const call = webRtcCall();
  const micWasOpen = Boolean(call && !call.stopped && !call.micMuted);
  // Some phones forget to report the end. The microphone must not stay closed.
  const mine = { turn, call, micWasOpen, timer: setTimeout(() => speech === mine && stopSpeech(), 8000 + turn.output.length * 250) };
  speech = mine;
  if (micWasOpen) call.setMicMuted(true);
  words.onend = words.onerror = () => {
    if (speech === mine) stopSpeech();
  };
  speechSynthesis.speak(words);
  if (turn.dom) markPlaying(turn);
  renderUi();
}

async function replay(turn) {
  if (!turn.chunks.length) {
    speak(turn);
    return;
  }
  stopSpeech(); // another translation may still be read aloud
  await openPlayer();
  await player.resume();
  player.flush();
  player.setMuted(false);
  for (const chunk of turn.chunks) player.enqueue(chunk, { keepAll: true });
  markPlaying(turn);
}

const turnView = new TurnView({
  feed,
  mine: $('#messagesA'),
  partner: $('#messagesB'),
  speakerLabel: (pane) => (pane === 'A' ? t().speakerAMe : t().speakerBPartner),
  cueLabel: () => t().showToPartner,
  ownPrefix: (lang) => faceView.ownPrefix(lang),
  buildActions: (turn) => [
    ...(canReplay(turn) ? [actionButton('sound', t().replayBtn, () => void replay(turn), 'act-replay')] : []),
    actionButton('expand', t().showCardBtn, () => openShowCard(turn), 'act-big'),
    actionButton('copy', t().copyBtn, (btn) => void copyText(turn.output, btn)),
  ],
  onFinished: (turn, added) => {
    saveTurn(turn);
    announce(`${turn.dom.who.textContent}: ${added}`, outputLang(turn));
  },
  onFaceChange: () => {
    faceView.fit();
    renderEmptyState();
  },
});

const faceView = new FaceView({
  root: app,
  sides: {
    A: { section: $('#paneMe'), text: $('#messagesA'), guide: $('#guideA'), note: $('#noteA'), button: talkButtons.A, label: $('#speakerALabel'), sub: $('#speakerAState') },
    B: { section: $('#panePartner'), text: $('#messagesB'), guide: $('#guideB'), note: $('#noteB'), button: talkButtons.B, label: $('#speakerBLabel'), sub: $('#speakerBState') },
  },
});

function saveTurn(turn) {
  historyTurns = appendHistoryTurn(
    { ts: turn.ts, pane: turn.pane, langA: turn.langA, langB: turn.langB, inputText: turn.input, outputText: turn.output },
    historyTurns,
  );
}

/** Which person a transcript belongs to: 'A' = me, 'B' = partner. */
function resolvePane(kind, text, langCode, speaker) {
  if (speaker) return speaker;
  const { langA, langB } = pair();
  if (activeEngine === 'gpt-live' && faceSpeaker) {
    // The last words of one person, and the translation, can arrive after the tap on the other button.
    const written = clearSide(text, langA, langB);
    return kind === 'output' ? { A: 'B', B: 'A' }[written] || faceSpeaker : written || faceSpeaker;
  }
  if (simulMode) return simulDirection === 'listen' ? 'B' : 'A';
  if (kind === 'output') return currentTurnPane || resolvePaneTarget({ kind, text, langCode, langA, langB });
  const detected = detectTextScriptLang(text, langA, langB, langCode);
  const isB = detected === detectTextScriptLang('', langB, langB, langB);
  const isA = detected === detectTextScriptLang('', langA, langA, langA);
  if (isA || isB) return isB ? 'B' : 'A';
  return currentTurnPane || resolvePaneTarget({ kind: 'input', text, langCode, langA, langB });
}

function putText(kind, text, finished, { speaker = null, lang = '' } = {}) {
  currentTurnPane = resolvePane(kind, text, lang, speaker);
  const { langA, langB } = pair();
  // "Listen" in simultaneous mode has no fixed partner language.
  const partnerLang = simulMode && simulDirection === 'listen' ? lang || detectTextScriptLang(text) || partnerLangMemory : langB;
  const place = { finished, pane: currentTurnPane, langA, langB: partnerLang };
  if (kind === 'input') turnView.setInput(text, place);
  else turnView.setOutput(text, place);
}

const textsOf = (detail) => openTexts[detail.speaker || 'shared'];

function finishInput(detail = {}) {
  const texts = textsOf(detail);
  if (texts.input.trim()) putText('input', texts.input, true, detail);
  texts.input = '';
  texts.inputHead = '';
}

function finishOutput(detail = {}) {
  const texts = textsOf(detail);
  if (texts.output.trim()) {
    texts.rewriter.flush();
    const text = texts.rewriter.supersede(texts.output) || texts.output;
    putText('output', text.trim(), true, detail);
    overlayChannel?.postMessage({ type: 'outputTranscription', text, finished: true });
    currentTurnPane = null;
    if (lastAction?.resend) lastAction = async () => {}; // the phrase has its answer
  }
  texts.output = '';
  texts.shown = '';
}

/** Without a speaker everything ends. Else only the words of that person: the other one may be in the middle of a sentence. */
function finishTurn({ speaker } = {}) {
  for (const who of speaker ? [speaker] : [null, 'A', 'B']) {
    finishInput({ speaker: who });
    finishOutput({ speaker: who });
  }
  if (Object.values(openTexts).some((texts) => texts.input || texts.output)) return;
  turnView.reset();
  currentTurnPane = null;
  overlayChannel?.postMessage({ type: 'turnComplete' });
}

const other = (speaker) => ({ A: 'B', B: 'A' }[speaker]);

function addOutput(detail) {
  const texts = textsOf(detail);
  if (!detail.boundary) {
    texts.output = detail.finished ? detail.text : texts.output + detail.text;
    if (!detail.finished) {
      texts.shown += texts.rewriter.feed(detail.text);
      const text = texts.shown || texts.output;
      putText('output', text, false, detail);
      overlayChannel?.postMessage({ type: 'outputTranscription', text, finished: false });
    }
  }
  if (detail.finished) finishOutput(detail);
}

function addInput(detail) {
  const texts = textsOf(detail);
  if (detail.kind === 'input' && !detail.boundary) {
    const whole = detail.finished && detail.text.startsWith(texts.inputHead) ? detail.text.slice(texts.inputHead.length) : detail.text;
    texts.input = detail.finished ? whole : texts.input + detail.text;
    if (!detail.speaker && !simulMode) startNewSpeaker(texts);
  }
  const shown = detail.kind === 'interim' ? `${texts.input} ${detail.text}`.trim() : texts.input;
  if (detail.finished) finishInput(detail);
  else if (shown.trim()) putText('input', shown, false, detail);
}

/** One microphone hears both people. A quick answer in the other language is a turn of its own. */
function startNewSpeaker(texts) {
  const { langA, langB } = pair();
  const [first, second] = splitSpeakers(texts.input, langA, langB) || [];
  if (!second) return;
  const head = texts.inputHead + first;
  texts.input = first;
  finishInput();
  texts.input = second;
  texts.inputHead = head;
}

function onTranscript({ detail }) {
  lastUse = Date.now();
  const isOutput = detail.kind === 'output';
  // The screen shows one open sentence of each kind, so the words of the other person end first.
  if (detail.speaker && !detail.boundary) (isOutput ? finishOutput : finishInput)({ speaker: other(detail.speaker) });
  if (isOutput) addOutput(detail);
  else addInput(detail);
  renderUi();
}

/* ---------- travel companion ---------- */

const guide = new Companion({
  dom: {
    root: $('#guide'), video: $('#guideVideo'), feed: $('#guideFeed'), intro: $('#guideIntro'), working: $('#guideWorking'),
  },
  strings: t,
  announce,
  getSnapshot: () => {
    const { langA, langB } = pair();
    return {
      ...getConfigSnapshot(),
      mode: 'companion',
      langA,
      langB,
      me: languageName(langA, 'en'),
      other: languageName(langB, 'en'),
    };
  },
  getPhoto: () => textCamera.held?.photo || null,
  showPhrase: ({ phrase, meaning }) => {
    const { langA, langB } = pair();
    if (showCard.open) showCard.close();
    openShowCard({ pane: 'A', langA, langB, output: phrase, meaning, chunks: [] });
  },
  onIdle: (step) => {
    if (step === 'end') {
      endSession();
      showNotice({ code: 'guide-idle', title: t().guideCallIdleTitle, hint: t().guideCallIdleText, action: null });
    } else {
      // A held picture is being read. It gets more time, but not without an end.
      if (textCamera.frozen && Date.now() - guide.lastActivity < 600_000) return;
      void setGuideCamera(false);
      showNotice({ code: 'guide-idle', title: t().guideCameraIdleTitle, hint: t().guideCameraIdleText, action: null });
    }
  },
});

guide.session.addEventListener('status', onEngineStatus);
guide.session.addEventListener('flat-cost', ({ detail }) => costTracker.recordFlatDurationCost(detail.ms, detail.usdPerMin));
guide.session.addEventListener('mic-level', ({ detail }) => {
  micAnswered();
  updateMicMeter(detail.rms || 0);
});
guide.session.addEventListener('transcript', ({ detail }) => {
  lastUse = Date.now();
  if (detail.text) $('#guideFeed').classList.remove('is-past');
  if (detail.kind === 'output' && detail.text) autoReads = 0; // it answers, so the camera is in use. The microphone also hears strangers
});
guide.session.addEventListener('work-cost', ({ detail }) => costTracker.recordUsd(detail));

const textCamera = new TextCamera({
  video: $('#guideVideo'),
  layer: $('#camLayer'),
  getLanguages: () => ({ language: languageName(pair().langA, 'en'), place: languageName(pair().langB, 'en'), zone: Intl.DateTimeFormat().resolvedOptions().timeZone || '' }),
  getRates: () => (pair().langA === 'ko' ? loadRates() : Promise.resolve(null)),
});
let camTextOn = true;
let camLast = '';
let autoReads = 0; // since the traveler last did something

const useCamera = () => {
  autoReads = 0;
  guide.touch();
};

const cameraTools = new CameraTools(() => renderCamTools());
cameraTools.watch($('.cam-text'));
$('#guideVideo').addEventListener('loadeddata', () => cameraTools.refresh());

guide.session.addEventListener('camera-change', ({ detail }) => {
  cameraTools.use(detail.facingMode === 'user' ? null : detail.stream?.getVideoTracks()[0]);
  syncTextCamera();
  if (detail.enabled) void wakeLock.acquire();
  else if (guide.session.stopped) void wakeLock.release();
  renderGuide();
});

/** The labels belong to a picture from the back camera. The front one is mirrored and shows people. */
function syncTextCamera() {
  const { cameraEnabled, facingMode } = guide.session;
  if (guideOpen && textCamera.held) { // the photo stays on the screen, whatever the camera behind it does
    if (cameraEnabled) void guide.session.setVideoHeld(true);
    return;
  }
  releasePhoto();
  void guide.session.setVideoHeld(false);
  if (!guideOpen || !cameraEnabled || !camTextOn || facingMode === 'user') return;
  if (!isCamBlocked(syncTextCamera)) textCamera.start();
}

/** Each photo is a paid call, so the login or a key comes first. `then` runs when it is there. */
function isCamBlocked(then) {
  if (isLoginMissing()) askCamLogin(then);
  else if (configLoaded && hasNoKey()) askCamKey(then);
  else return false;
  return true;
}

function askCamKey(then) {
  const ask = () => keySheet.open(() => {
    hideNotice('cam-text');
    then();
  });
  showNotice({ code: 'cam-text', title: t().keysNeededTitle, hint: t().keysNeededText, action: 'settings', label: t().keysAddBtn, onAction: ask });
  if (!$('#keySheet').open) ask();
}

function askCamLogin(then) {
  const login = () => openLogin(() => {
    hideNotice('cam-text'); // now, not after the first label, because the picture changes its size with the notice
    then();
  });
  showNotice({ ...noticeFor('login'), code: 'cam-text', onAction: login });
  if (!$('#loginSheet').open) login();
}

/* A finished photo is kept until the next one, so the way to the interpreter and back does not lose it. */
let lastPhoto = null; // a File

function keepPhoto() {
  if (!textCamera.held) return;
  void textCamera.picture().then((picture) => {
    if (!picture) return;
    lastPhoto = photoFile(picture, t().camFile);
    renderCamBar();
  }).catch(() => {});
}

/** Ends the reading. A finished photo can still be looked at. */
function releasePhoto() {
  keepPhoto();
  textCamera.stop();
}

textCamera.addEventListener('state', ({ detail }) => {
  if (detail.state !== camLast) {
    // Reading keeps the camera on, but a forgotten phone in front of a busy street must not read all day.
    if (detail.state === 'done' && ++autoReads <= 20) guide.touch();
    const said = { done: detail.missed ? t().camMissed(detail.missed) : t().camAnnounce(detail.count), none: detail.missed ? t().camMissed(detail.missed) : t().camNone, small: t().camSmall }[detail.state];
    if (said) announce(said);
    camLast = detail.state;
  }
  if (!detail.count) closeCamBig();
  // Not while it looks or reads again: the button for the login or the retry must stay long enough to be tapped.
  if (['done', 'none', 'small', 'off'].includes(detail.state)) hideNotice('cam-text');
  renderCamBar(detail);
});
textCamera.addEventListener('cost', ({ detail }) => costTracker.recordUsd(detail));
guide.session.addEventListener('photo-cost', ({ detail }) => {
  if (detail) costTracker.recordUsd((detail.in * 2 + detail.out * 10) / 1e6); // gpt-6-sol, see text-camera.js
});
textCamera.addEventListener('failed', ({ detail }) => {
  const code = classifyError(detail);
  if (code === 'login') {
    askCamLogin(() => textCamera.retry());
    return;
  }
  if (code.startsWith('key-')) {
    const isGemini = !hasKeyFor('gpt-live');
    showNotice({ ...getNotice(code, uiLang, { key: isGemini ? 'Gemini API' : 'OpenAI API' }), code: 'cam-text', label: t().keysAddBtn, onAction: () => keySheet.open(() => textCamera.retry(), isGemini ? 'gemini' : 'openai', { wasRefused: code === 'key-rejected' }) });
    return;
  }
  const own = { offline: [t().camOfflineTitle, t().camOfflineText], server: [t().camFailed, t().camFailedText], unknown: [t().camFailed, t().camFailedText] }[code];
  const next = own ? { title: own[0], hint: own[1], action: 'retry' } : getNotice(code, uiLang, { key: 'OpenAI API', installed: isRunningStandalone() });
  showNotice({ ...next, code: 'cam-text', onAction: next.action === 'retry' ? () => textCamera.retry() : null });
});

const shortDate = (date) => date.split('-').slice(1).map(Number).join('/');

const showsOriginal = () => $('#camLayer').classList.contains('is-original');

function renderCamBar({ state, count, total, missed, frozen } = textCamera.detail) {
  const hasLabels = guide.session.cameraEnabled && guide.session.facingMode !== 'user';
  $('#camBar').hidden = !hasLabels && !frozen;
  $('#camShot').hidden = !frozen;
  $('#guide').classList.toggle('is-held', frozen);
  if (!frozen) document.body.classList.remove('cam-bare');
  $('#camTextBtn').hidden = frozen;
  $('#camTextBtn').setAttribute('aria-pressed', String(camTextOn));
  $('#camFreezeBtn').hidden = !camTextOn || frozen;
  $('#camSaveBtn').disabled = state !== 'done';
  $('#camLastBtn').hidden = !lastPhoto || frozen;
  const original = frozen && showsOriginal();
  $('#camOriginalBtn').textContent = original ? t().camTranslated : t().camOriginal;
  const won = textCamera.rates && $('#camLayer [data-currency]') && shortDate(textCamera.rates.date);
  const done = () => (original ? t().camShowsOriginal : missed ? t().camMissed(missed) : frozen ? (won ? t().camShotDoneWon(won) : t().camShotDone) : won ? t().camDoneWon(won) : t().camDone);
  const text = camTextOn || frozen ? { looking: t().camLooking, reading: t().camReading(count, total), done: done(), none: missed ? t().camMissed(missed) : t().camNone, small: t().camSmall, failed: t().camFailed }[state] || '' : '';
  if ($('#camState').textContent !== text) $('#camState').textContent = text;
  $('#camState').hidden = !text;
  renderCamTools();
}

/** The small buttons over the picture: only those that do something now. */
function renderCamTools() {
  const { frozen } = textCamera;
  cameraTools.setHeld(frozen);
  $('.cam-text').classList.toggle('can-zoom', cameraTools.canZoom);
  $('#camLightBtn').hidden = !cameraTools.hasLight || frozen;
  $('#camLightBtn').setAttribute('aria-pressed', String(cameraTools.isLit));
  $('#guideFlipBtn').hidden = !guide.session.cameraEnabled || frozen;
  $('#camBareBtn').hidden = !frozen;
  $('#camBareBtn').setAttribute('aria-pressed', String(document.body.classList.contains('cam-bare')));
  const { times } = cameraTools;
  $('#camZoomBtn').hidden = !cameraTools.canZoom || times === 1;
  $('#camZoomBtn').textContent = `${times}×`;
  $('#camZoomBtn').setAttribute('aria-label', t().camZoomReset(times));
}

$('#camLightBtn').addEventListener('click', () => {
  useCamera();
  void cameraTools.setLight(!cameraTools.isLit);
});
$('#camZoomBtn').addEventListener('click', () => cameraTools.resetZoom());
$('#camBareBtn').addEventListener('click', toggleBare);

/** On a held photo the controls lie on some lines. This hides them, so every line can be read and tapped. */
function toggleBare() {
  useCamera();
  document.body.classList.toggle('cam-bare');
  renderCamTools();
}

$('#camTextBtn').addEventListener('click', () => {
  camTextOn = !camTextOn;
  syncTextCamera();
  renderCamBar();
});

/** A photo is on the screen now: the live picture is not sent any more, and the way on is one of the held buttons. */
function onPhotoHeld() {
  lastPhoto = null;
  if (guide.session.cameraEnabled) void guide.session.setVideoHeld(true);
  renderCamBar();
  if (textCamera.state === 'reading') announce(t().camReading(0, 0));
  $('#camAgainBtn').focus({ preventScroll: true });
}

/** One tap takes the photo. The translated picture then comes by itself. */
$('#camFreezeBtn').addEventListener('click', () => {
  useCamera();
  if (isCamBlocked(syncTextCamera)) return;
  textCamera.setFrozen(true);
  onPhotoHeld();
});

/** A photo of the phone. Its picker also offers the camera of the phone, so this works when the live camera does not. */
async function openPhoto(file) {
  if (!file || !guideOpen) return;
  if (isCamBlocked(() => void openPhoto(file))) return;
  useCamera();
  closeCamBig();
  hideNotice('camera');
  try {
    await textCamera.openPhoto(file);
  } catch {
    showNotice({ code: 'cam-text', title: t().camOpenFailed, hint: t().camOpenFailedText, action: null });
    return;
  }
  if (!guideOpen) releasePhoto(); // the traveler left while the picture opened
  else onPhotoHeld();
}
$('#camPhotoBtn').addEventListener('click', () => $('#camFile').click());
$('#camFile').addEventListener('change', ({ target }) => {
  const [file] = target.files;
  target.value = ''; // the same photo can be chosen again
  void openPhoto(file);
});

$('#camAgainBtn').addEventListener('click', () => {
  useCamera();
  closeCamBig();
  const { cameraEnabled, facingMode } = guide.session;
  if (!cameraEnabled || !camTextOn || facingMode === 'user') textCamera.stop();
  else textCamera.setFrozen(false);
  renderCamBar();
  ($('#camFreezeBtn').hidden ? $('#guideBackBtn') : $('#camFreezeBtn')).focus({ preventScroll: true });
  if (!cameraEnabled) {
    void setGuideCamera(true);
    return;
  }
  void guide.session.setVideoHeld(false);
  void guide.session.reviveCamera().catch((err) => showCameraNotice(err, openCameraAgain)); // another app may have ended it
});
/** Rejects with an AbortError when the traveler closes the sheet. */
async function saveFile(file) {
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }); // on a phone this sheet also holds "save to photos"
    return;
  }
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: file.name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000); // Safari asks first, and needs the address after the answer
}
const photoFile = (picture, name) => new File([picture], `${name}-${new Date().toLocaleString('sv-SE').slice(0, 16).replace(/[: ]/g, '-')}.jpg`, { type: 'image/jpeg' });

/** @param getFile () => Promise of the picture to save, or of null while there is none */
async function savePhoto(btn, getFile) {
  try {
    const file = await getFile();
    if (!file) return;
    await saveFile(file);
    flashLabel(btn, t().camSaved);
  } catch (err) {
    if (err?.name === 'AbortError') return; // closing the sheet is no failure
    $('#lastPhoto').close();
    showNotice({ code: 'cam-text', title: t().camSaveFailed, hint: t().camSaveFailedText, action: null });
  }
}
$('#camOriginalBtn').addEventListener('click', () => {
  useCamera();
  textCamera.showOriginal(!showsOriginal());
  renderCamBar();
});
$('#camSaveBtn').addEventListener('click', ({ currentTarget }) => {
  useCamera();
  void savePhoto(currentTarget, async () => {
    if (showsOriginal()) { // what is on the screen is what is saved
      const plain = await new Promise((done) => { textCamera.held.photo.toBlob(done, 'image/jpeg', 0.92); });
      if (!plain) throw new Error('The picture could not be made');
      return photoFile(plain, t().camFileOriginal);
    }
    const picture = await textCamera.picture();
    return picture && photoFile(picture, t().camFile);
  });
});
$('#camLastBtn').addEventListener('click', async () => {
  useCamera();
  const picture = await createImageBitmap(lastPhoto); // the security rules of the page allow no blob address
  const { width, height } = picture;
  const view = Object.assign($('#lastPhotoView'), { width, height });
  view.getContext('2d').drawImage(picture, 0, 0);
  picture.close();
  $('#lastPhoto').showModal();
});
$('#lastPhotoSaveBtn').addEventListener('click', ({ currentTarget }) => void savePhoto(currentTarget, async () => lastPhoto));

/* The large card of one line */
let bigLabel = null;

function closeCamBig() {
  const big = $('#camBig');
  if (big.contains(document.activeElement) && bigLabel?.isConnected) bigLabel.focus({ preventScroll: true });
  big.hidden = true;
  bigLabel = null;
}

function openCamBig(label) {
  const { text, original, currency } = label.dataset;
  const { langA, langB } = pair();
  bigLabel = label;
  $('#camBigText').lang = langA;
  $('#camBigText').textContent = label.textContent;
  // The staff reads the line as it stands on the menu.
  const from = $('#camBigFrom');
  from.lang = text ? langB : langA;
  from.textContent = text || original || '';
  from.hidden = !from.textContent;
  const rate = currency && textCamera.rates?.won[currency];
  const unit = rate < 1 ? 100 : 1;
  $('#camBigRate').hidden = !rate;
  $('#camBigRate').textContent = rate ? t().camRate(`${unit} ${currency} = ${(rate * unit).toFixed(2)}`, shortDate(textCamera.rates.date)) : '';
  $('#camBig').hidden = false;
  $('#camBig').scrollTop = 0;
  announce(label.textContent, langA);
}

$('.cam-text').addEventListener('click', (e) => {
  const label = e.target.closest('.cam-label') || textCamera.labelNear(e.clientX, e.clientY);
  if (label) {
    useCamera();
    const same = bigLabel && !$('#camBig').hidden && $('#camBigText').textContent === label.textContent;
    if (same) closeCamBig();
    else openCamBig(label);
  } else if (textCamera.frozen) toggleBare();
  else cameraTools.tap(e);
});
$('#camBig').addEventListener('click', closeCamBig);

function renderGuide() {
  const on = guide.session.cameraEnabled;
  const btn = $('#guideCameraBtn');
  btn.querySelector('span').textContent = on ? t().guideCameraStop : t().guideCameraOn;
  renderCamBar();
  $('#guideExamples').replaceChildren(...t().guideExamples.map((text) => {
    const li = document.createElement('li');
    const ask = document.createElement('button');
    ask.type = 'button';
    ask.textContent = text;
    ask.addEventListener('click', () => void askGuide(text));
    li.append(ask);
    return li;
  }));
}

/** Starts the call when needed, then asks. */
async function askGuide(text) {
  if (guide.session.state === 'CONNECTED') {
    if (guide.ask(text)) $('#guideFeed').classList.remove('is-past');
    return;
  }
  await run((isOld) => {
    pendingText = text; // set at each try, so the question survives a login or a retry
    return startListening(isOld);
  });
}

async function setGuideCamera(on) {
  hideNotice('guide-idle');
  hideNotice('camera');
  autoReads = 0;
  try {
    await guide.session.setCameraEnabled(on);
  } catch (err) {
    showCameraNotice(err, openCameraAgain);
  }
}

/** After a camera that failed: the one of this view. */
function openCameraAgain() {
  void (guideOpen ? setGuideCamera(true) : setCamera(true));
}

let beforeGuide = { mode: 'auto', face: false, listening: false }; // what the way back brings again

function setGuideOpen(open) {
  if (open === guideOpen) return;
  if (open) {
    wakeServer();
    beforeGuide = {
      mode: simulMode ? 'simul' : pttMode ? 'hold' : 'auto',
      face: faceOpen,
      listening: !faceOpen && !pttMode && !textOnly && (Boolean(currentRun?.listens) || (isLive() && isHearing())),
    };
  }
  if (isLive() || starting) endSession();
  settleDrain();
  if (open) {
    setFaceOpen(false);
    if (beforeGuide.mode !== 'auto') setListenMode('auto', { keep: true });
    if (gptSession.cameraEnabled) void gptSession.setCameraEnabled(false); // a phone has one camera at a time
  }
  clearFailure();
  for (const code of ['guide-idle', 'camera', 'cam-text']) hideNotice(code);
  lastAction = null;
  guideOpen = open;
  if (!open && beforeGuide.mode !== 'auto' && activeEngine === 'gemini') setListenMode(beforeGuide.mode, { keep: true });
  renderEngineUi();
  document.body.classList.toggle('view-guide', open);
  document.querySelector('meta[name="theme-color"]').content = open || document.documentElement.dataset.theme === 'dark' ? '#0c0f16' : '#ffffff';
  if (open) {
    guide.touch();
    void setGuideCamera(true); // one tap on the first screen is enough
  } else {
    void setGuideCamera(false);
    syncTextCamera(); // also when the camera was off behind a photo
    closeCamBig();
    $('#guideFeed').classList.add('is-past'); // the next visit begins with the camera, and the answers are still there
    turnView.scrollToEnd();
    safeSet(GUIDE_SEEN_KEY, 'true');
  }
  $('#guideIntro').classList.toggle('is-seen', safeGet(GUIDE_SEEN_KEY, 'false') === 'true');
  renderGuide();
  renderUi();
  (open ? $('#guideBackBtn') : $('#guideBtn')).focus({ preventScroll: true });
  if (open) return;
  if (beforeGuide.face) setFaceOpen(true);
  else if (beforeGuide.listening) void run(startListening); // the tap on "back" continues the talk
}

$('#guideBtn').addEventListener('click', () => setGuideOpen(true));
$('#faceCameraBtn').addEventListener('click', () => setGuideOpen(true));
$('#guideBackBtn').addEventListener('click', () => setGuideOpen(false));
$('#guideFeed').addEventListener('click', () => $('#guideFeed').classList.remove('is-past'));
$('#guideCameraBtn').addEventListener('click', () => {
  const on = !guide.session.cameraEnabled;
  if (on && textCamera.frozen) releasePhoto(); // the live picture was asked for
  void setGuideCamera(on);
});
$('#guideFlipBtn').addEventListener('click', async () => {
  try {
    await guide.session.flipCamera();
  } catch (err) {
    showCameraNotice(err, openCameraAgain);
  }
});

/* ---------- interpreter events ---------- */

for (const engine of [session, dualSpeaker, gptSession]) {
  engine.addEventListener('status', onEngineStatus);
  engine.addEventListener('transcript', onTranscript);
  engine.addEventListener('turn', ({ detail }) => {
    finishTurn(detail);
    if (textOnly && !pendingText) closeTextSessionIn(activeEngine === 'gpt-live' ? 8000 : 1500);
    renderUi();
  });
  engine.addEventListener('audio-sent', ({ detail }) => costTracker.recordInputAudio(detail.ms, detail.connId));
  engine.addEventListener('usage', ({ detail }) => costTracker.recordUsageMetadata(detail.usageMetadata, detail.connId));
  engine.addEventListener('model-fallback', ({ detail }) => updateActiveModelBadge(detail.to));
  engine.addEventListener('interrupted', () => player.flush());
  engine.addEventListener('audio', ({ detail }) => {
    costTracker.recordOutputAudioBytes(Math.floor((detail.data.length * 3) / 4), detail.connId);
    const audible = !outputMuted && isLive();
    if (audible) player.enqueue(detail.data, { keepAll: !simulMode }); // a skipped sentence is worse than a late one
    if (!audible ? isAudibleBase64Pcm(detail.data) : player.lastChunkAudible) {
      const turn = turnView.addAudio(detail.data);
      if (turn && audible) markPlaying(turn);
    }
  });
}

gptSession.addEventListener('flat-cost', ({ detail }) => {
  costTracker.recordFlatDurationCost(detail.ms, detail.usdPerMin);
});
for (const call of [gptSession, guide.session]) {
  call.addEventListener('mic-lost', ({ detail }) => {
    if (call !== webRtcCall() || textOnly) return;
    if (!detail.ended) showNotice(noticeFor('mic-silent'));
    else if (document.visibilityState === 'visible') fail('mic-missing'); // else it is opened again on the way back
  });
  call.addEventListener('mic-back', () => hideNotice('mic-silent'));
  call.addEventListener('sound-blocked', showSoundBlocked);
  call.addEventListener('camera-failed', ({ detail }) => showCameraNotice(detail, openCameraAgain));
}
gptSession.addEventListener('idle', endForgotten);
gptSession.addEventListener('mic-level', ({ detail }) => {
  micAnswered();
  if (activeEngine === 'gpt-live') updateMicMeter(detail.rms || 0);
});
gptSession.addEventListener('camera-change', ({ detail }) => {
  $('#cameraPreviewVideo').srcObject = detail.enabled && detail.stream ? detail.stream : null;
  $('#cameraPreviewWrap').classList.toggle('hidden', !detail.enabled || activeEngine !== 'gpt-live');
  $('#cameraToggleBtn').setAttribute('aria-checked', String(Boolean(detail.enabled)));
  updateActiveModelBadge();
});
dualSpeaker.addEventListener('active-change', () => {
  renderUi();
  updateActiveModelBadge();
});

function isNearFeedEnd() {
  return feed.scrollHeight - feed.scrollTop - feed.clientHeight <= 80;
}
feed.addEventListener('scroll', () => {
  $('#toLatestBtn').hidden = turnView.isEmpty || isNearFeedEnd();
}, { passive: true });
$('#toLatestBtn').addEventListener('click', () => {
  turnView.scrollToEnd();
  feed.focus({ preventScroll: true });
});

/* ---------- empty state and ready-made phrases ---------- */

function renderEmptyState() {
  $('#emptyState').hidden = !turnView.isEmpty;
}

/** A phrase with a fixed translation. It needs no connection. */
function showReady(mine, theirs) {
  turnView.restore([{ ts: Date.now(), pane: 'A', ...pair(), inputText: mine, outputText: theirs }]);
  saveTurn(turnView.last);
  turnView.scrollToEnd();
  feed.focus({ preventScroll: true });
}

function renderStarters() {
  const { langA, langB } = pair();
  const [me, other] = [nameOf(langA), nameOf(langB)];
  const oneLanguage = langA === langB; // simultaneous mode that listens to any language
  $('#emptyHint').hidden = oneLanguage;
  $('#starters').hidden = oneLanguage;
  if (oneLanguage) {
    $('#emptyTitle').textContent = withParticle(t().emptyTitleListen.replace('{me}', me));
    return;
  }
  const title = withParticle(t().emptyTitle.replace('{me}', me).replace('{other}', other));
  const at = title.indexOf(other, title.indexOf(me) + me.length);
  const em = document.createElement('em');
  em.textContent = other;
  $('#emptyTitle').replaceChildren(title.slice(0, at), em, title.slice(at + other.length));

  $('#starters').replaceChildren(...STARTER_PHRASES.map((phrase) => {
    const mine = phrase[langA] || phrase[uiLang];
    const theirs = phrase[langA] ? phrase[langB] : '';
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    const b = document.createElement('b');
    b.textContent = mine;
    btn.append(b);
    if (theirs) {
      const i = document.createElement('i');
      i.lang = langB;
      layoutText(i, theirs, langB);
      btn.append(i);
    }
    btn.insertAdjacentHTML('beforeend', '<svg class="ic" aria-hidden="true"><use href="#i-arrow"/></svg>');
    btn.addEventListener('click', () => {
      if (!theirs) {
        translateText(mine);
        return;
      }
      showReady(mine, theirs);
    });
    li.append(btn);
    return li;
  }));
}

/* ---------- typed text ---------- */

function flushText() {
  if (!pendingText) return;
  if (guideOpen) {
    if (guide.ask(pendingText)) {
      $('#guideFeed').classList.remove('is-past');
      pendingText = '';
      lastAction = startListening;
    }
    return;
  }
  const text = pendingText;
  if (!currentEngine().sendText(text)) return;
  pendingText = '';
  // "Try again" must not send the phrase twice. Only the other engine may, when this one fails before the answer.
  lastAction = textOnly ? Object.assign(async () => {}, { resend: lastAction, text }) : startListening;
  if (textOnly) closeTextSessionIn(30_000);
}

/**
 * The session for a typed phrase broke. The next connection sends the phrase again, when no answer had begun.
 * @returns {boolean} false when nothing is left to do, so nothing is opened again
 */
function keepTypedText() {
  clearTimeout(textTimer);
  if (textsOf({}).output) finishTurn();
  if (lastAction?.resend) {
    pendingText = lastAction.text;
    lastAction = lastAction.resend;
  }
  if (pendingText) return true;
  stopEngines();
  renderUi();
  return false;
}

/** A session that was opened only for typed text closes by itself, so no time or money runs on. */
function closeTextSessionIn(ms) {
  clearTimeout(textTimer);
  textTimer = setTimeout(() => {
    if (!textOnly) return;
    if (player.isPlaying(0.5)) {
      closeTextSessionIn(1000);
      return;
    }
    if (lastAction?.resend) { // no answer has come
      lastAction = lastAction.resend;
      fail('server');
      return;
    }
    stopEngines();
    renderUi();
  }, ms);
}

function translateText(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return;
  settleDrain();
  finishTurn();
  const turn = turnView.setInput(text, { finished: true, pane: 'A', ...pair() });
  void run(async (isOld) => {
    turnView.reopen(turn); // a failed try, for example before the login, has closed it
    currentTurnPane = 'A';
    pendingText = text;
    if (dualSpeaker.isActive) dualSpeaker.stopAll();
    const gpt = activeEngine === 'gpt-live';
    const engine = gpt ? gptSession : session;
    if (engine.stopped) {
      // Typing never opens the microphone.
      textOnly = true;
      micMuted = true;
      micActive = false;
      if (gpt) gptSession.setMicMuted(true);
    }
    if (!gpt) {
      await openPlayer();
      await player.resume();
      if (isOld()) return;
      player.setMuted(outputMuted);
    }
    await (engine.stopped ? engine.start({ listen: false }) : null);
    if (!isOld()) flushText();
  }, { listens: false });
}

/* ---------- languages ---------- */

function setSlotFlag(slot, langCode) {
  const el = renderFlagElement(langCode);
  if (el) slot.replaceChildren(el);
}

/** A name that does not fit is shown as its language code, never as half a word. */
function fitPairNames() {
  for (const trigger of [$('#sourceLangTrigger'), $('#targetLangTrigger')]) {
    trigger.textContent = trigger.dataset.name;
    if (trigger.scrollWidth > trigger.clientWidth + 1) trigger.textContent = trigger.dataset.code;
  }
}
window.addEventListener('resize', fitPairNames);

function renderPair() {
  const { langA, langB } = pair();
  for (const [trigger, code, label] of [
    [$('#sourceLangTrigger'), langA, t().myLangLabel],
    [$('#targetLangTrigger'), langB, simulMode ? t().translateToLabel : t().partnerLangLabel],
  ]) {
    const name = nameOf(code);
    trigger.title = name;
    trigger.dataset.name = name;
    trigger.dataset.code = code.split('-')[0].toUpperCase();
    trigger.setAttribute('aria-label', `${label}: ${name}`);
    trigger.classList.toggle('is-long', name.length > (/[가-힣]/.test(name) ? 4 : 8));
    trigger.nextElementSibling.setAttribute('aria-label', label);
  }
  $('#sourceLangWrapper').hidden = simulMode;
  swapLangBtn.hidden = simulMode;
  $('#autoDetectLabel').hidden = !simulMode;
  $('#glossarySimulNote').hidden = !simulMode;

  fitPairNames();

  setSlotFlag($('#paneAFlag'), langA);
  setSlotFlag($('#paneBFlag'), langB);
  faceView.setLanguages(langA, langB);
  renderStarters();

  const input = $('#textTranslateInput');
  input.lang = langA;
  input.setAttribute('aria-label', t().typeLabel.replace('{me}', nameOf(langA)));
  input.placeholder = withParticle(t().typePlaceholder.replace('{me}', nameOf(langA)));

  const [speak, listen] = simulDirectionBar.children;
  speak.textContent = t().simulSpeakBtn.replace('{other}', nameOf(simulDirection === 'speak' ? langB : partnerLangMemory));
  listen.textContent = t().simulListenBtn.replace('{me}', nameOf(langA));
  for (const btn of simulDirectionBar.children) {
    const on = btn.dataset.dir === simulDirection;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-pressed', String(on));
  }
}

function restartForLanguageChange() {
  player.flush();
  finishTurn();
  updateActiveModelBadge();
  if (guideOpen) {
    if (!guide.session.stopped) void guide.session.restart();
    return;
  }
  if (activeEngine === 'gpt-live') {
    if (!gptSession.stopped) void gptSession.restart();
    return;
  }
  if (!session.stopped) void session.restart();
  void dualSpeaker.restartAll();
}

/** After a change of the language pair: new labels, empty halves, new session settings. */
function onPairChanged() {
  cancelStart();
  syncLangDropdowns();
  restartForLanguageChange();
  closeCamBig();
  if (textCamera.on) textCamera.retry(); // the labels are in the old language
  guide.clear(); // and so are the phrases for the staff
  turnView.clearFaces();
}

function populateDropdown(input, dropdown, languages, popular) {
  const label = (code) => {
    const [name, own] = [nameOf(code), nameOf(code, code)];
    return name === own ? name : `${name} · ${own}`;
  };
  const option = (code) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'custom-select-option';
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', String(code === input.value));
    btn.classList.toggle('selected', code === input.value);
    btn.dataset.value = code;
    btn.tabIndex = code === input.value ? 0 : -1;
    btn.textContent = label(code);
    btn.addEventListener('click', () => pickLanguage(input, code));
    return btn;
  };
  const known = popular.filter((code) => code in languages);
  const rest = Object.keys(languages)
    .filter((code) => !known.includes(code))
    .sort((a, b) => nameOf(a).localeCompare(nameOf(b), uiLang));
  const divider = document.createElement('div');
  divider.className = 'custom-select-divider';
  const search = document.createElement('input');
  search.type = 'search';
  search.className = 'lang-search';
  search.placeholder = t().langSearch;
  search.setAttribute('aria-label', t().langSearch);
  const options = [...known, ...rest].map(option);
  search.addEventListener('input', () => {
    const query = search.value.trim().toLocaleLowerCase();
    for (const el of options) el.hidden = !el.textContent.toLocaleLowerCase().includes(query);
    divider.hidden = Boolean(query);
  });
  dropdown.replaceChildren(search, ...options.slice(0, known.length), divider, ...options.slice(known.length));
}

function pickLanguage(input, code) {
  finishTurn(); // with the old pair
  const prev = input.value;
  closeAllLangDropdowns();
  input.value = code;
  safeSet(LANG_PICKED_KEY, 'true');
  if (!simulMode && sourceLangInput.value === targetLangInput.value) {
    const other = input === sourceLangInput ? targetLangInput : sourceLangInput;
    other.value = prev !== code ? prev : (code === 'en' ? 'ko' : 'en');
  }
  if (targetLangInput.value !== sourceLangInput.value) partnerLangMemory = targetLangInput.value;
  safeSet(SOURCE_LANG_KEY, sourceLangInput.value);
  safeSet(TARGET_LANG_KEY, targetLangInput.value);
  onPairChanged();
}

function syncLangDropdowns() {
  const targetLangs = simulMode ? SIMUL_LANGUAGES : CONVO_LANGUAGES;
  const mapped = simulMode ? toSimulLanguageCode(targetLangInput.value) : toConvoLanguageCode(targetLangInput.value);
  if (!(sourceLangInput.value in CONVO_LANGUAGES)) sourceLangInput.value = POPULAR_CONVO_LANGUAGES[0];
  targetLangInput.value = mapped in targetLangs ? mapped : POPULAR_CONVO_LANGUAGES[0];
  populateDropdown(sourceLangInput, $('#sourceLangDropdown'), CONVO_LANGUAGES, POPULAR_CONVO_LANGUAGES);
  populateDropdown(targetLangInput, $('#targetLangDropdown'), targetLangs, simulMode ? POPULAR_SIMUL_LANGUAGES : POPULAR_CONVO_LANGUAGES);
  renderPair();
}

function closeAllLangDropdowns() {
  for (const wrap of document.querySelectorAll('.custom-select')) {
    const dropdown = wrap.querySelector('.custom-select-dropdown');
    const trigger = wrap.querySelector('.custom-select-trigger');
    if (!dropdown.classList.contains('open')) continue;
    if (dropdown.contains(document.activeElement)) trigger.focus();
    dropdown.classList.remove('open');
    trigger.setAttribute('aria-expanded', 'false');
    const search = dropdown.querySelector('.lang-search');
    if (search?.value) {
      search.value = '';
      search.dispatchEvent(new Event('input'));
    }
  }
}

for (const id of ['source', 'target']) {
  const trigger = $(`#${id}LangTrigger`);
  const dropdown = $(`#${id}LangDropdown`);
  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = !dropdown.classList.contains('open');
    closeAllLangDropdowns();
    dropdown.classList.toggle('open', willOpen);
    trigger.setAttribute('aria-expanded', String(willOpen));
    if (!willOpen) return;
    dropdown.style.top = `${trigger.getBoundingClientRect().bottom + 4}px`;
    dropdown.style.maxHeight = `${Math.max(160, Math.min(innerHeight * 0.6, innerHeight - trigger.getBoundingClientRect().bottom - 16))}px`;
    dropdown.querySelector('.selected')?.focus({ preventScroll: false });
  });
  dropdown.addEventListener('keydown', (e) => {
    const options = [...dropdown.querySelectorAll('.custom-select-option:not([hidden])')];
    const at = options.indexOf(document.activeElement);
    const next = { ArrowDown: at + 1, ArrowUp: Math.max(0, at - 1), Home: 0, End: options.length - 1 }[e.key];
    if (next === undefined || (at < 0 && ['Home', 'End'].includes(e.key))) return;
    e.preventDefault();
    options[Math.min(options.length - 1, next)]?.focus();
  });
  dropdown.addEventListener('focusout', (e) => {
    if (e.relatedTarget && !dropdown.contains(e.relatedTarget) && e.relatedTarget !== trigger) closeAllLangDropdowns();
  });
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('.custom-select-dropdown')) closeAllLangDropdowns();
});

swapLangBtn.addEventListener('click', () => {
  finishTurn(); // with the old pair
  const prev = sourceLangInput.value;
  sourceLangInput.value = targetLangInput.value;
  targetLangInput.value = prev;
  partnerLangMemory = prev;
  safeSet(LANG_PICKED_KEY, 'true');
  safeSet(SOURCE_LANG_KEY, sourceLangInput.value);
  safeSet(TARGET_LANG_KEY, targetLangInput.value);
  onPairChanged();
});

/* ---------- listening mode: auto, hold to talk, simultaneous ---------- */

/** `keep` is for a change that the app makes for a while. It leaves the saved choice of the traveler alone. */
function setListenMode(mode, { keep = false } = {}) {
  if (backup && !keep && mode !== 'auto') void switchEngine('gemini'); // chosen for good now, because only Gemini has these modes
  const nextSimul = mode === 'simul';
  stopSpeech();
  cancelStart();
  finishTurn();
  pttMode = mode === 'hold';
  if (!keep && !backup && mode !== 'auto') safeSet(ENGINE_KEY, 'gemini'); // only Gemini has these modes, and the next start must know it
  if (!keep) {
    safeSet(HOLD_KEY, String(pttMode));
    safeSet(SIMUL_KEY, String(nextSimul));
  }
  pttHolding = false;
  pttHoldSpeaker = null;
  dualSpeaker.deactivate();
  micMuted = true; // changing the mode never starts listening by itself
  if (activeEngine === 'gpt-live') gptSession.setMicMuted(true);
  if (pttMode && activeEngine === 'gpt-live') void switchEngine('gemini');
  if (nextSimul !== simulMode) {
    simulMode = nextSimul;
    if (simulMode) {
      setFaceOpen(false);
      dualSpeaker.stopAll();
      if (targetLangInput.value !== sourceLangInput.value) partnerLangMemory = targetLangInput.value;
      targetLangInput.value = resolveSimulTarget({ myLang: sourceLangInput.value, partnerLang: partnerLangMemory, simulDirection });
    } else if (targetLangInput.value === sourceLangInput.value) {
      targetLangInput.value = partnerLangMemory !== sourceLangInput.value ? partnerLangMemory : (sourceLangInput.value === 'en' ? 'ko' : 'en');
    }
    safeSet(TARGET_LANG_KEY, targetLangInput.value);
    onPairChanged();
  }
  renderListenMode();
  renderUi();
}

function renderListenMode() {
  const mode = pttMode ? 'hold' : simulMode ? 'simul' : 'auto';
  $('#autoToggle').checked = mode === 'auto';
  pttToggle.checked = mode === 'hold';
  simulToggle.checked = mode === 'simul';
  const byItself = guideOpen || activeEngine === 'gpt-live'; // GPT-Live finds the turns alone
  simulToggle.disabled = byItself;
  pttToggle.disabled = byItself;
  $('#listenModeHint').textContent = byItself ? t().hintGpt : { auto: t().hintAuto, hold: t().hintHold, simul: t().hintSimul }[mode];
  simulDirectionBar.hidden = !simulMode;
}

$('#listenModeSeg').addEventListener('change', (e) => setListenMode(e.target.value));

simulDirectionBar.addEventListener('click', (e) => {
  const dir = e.target.closest('.simul-dir-btn')?.dataset.dir;
  if (!dir || dir === simulDirection) return;
  finishTurn();
  simulDirection = dir;
  safeSet(SIMUL_DIR_KEY, dir);
  if (dir === 'listen') {
    if (targetLangInput.value !== sourceLangInput.value) partnerLangMemory = targetLangInput.value;
    targetLangInput.value = sourceLangInput.value;
  } else if (targetLangInput.value === sourceLangInput.value) {
    targetLangInput.value = resolveSimulTarget({ myLang: sourceLangInput.value, partnerLang: partnerLangMemory, simulDirection: dir });
  }
  safeSet(TARGET_LANG_KEY, targetLangInput.value);
  onPairChanged();
});

/** Hold with a finger, a mouse, or the Space / Enter key. */
function bindHold(btn, onPress, onRelease) {
  btn.addEventListener('pointerdown', (e) => {
    if (!pttMode || uiLook(getUiCase()) === 'error') return;
    e.preventDefault();
    try {
      btn.setPointerCapture(e.pointerId);
    } catch { /* the pointer is already gone */ }
    onPress();
  });
  btn.addEventListener('keydown', (e) => {
    if (!pttMode || e.repeat || ![' ', 'Enter'].includes(e.key) || uiLook(getUiCase()) === 'error') return;
    e.preventDefault();
    onPress();
  });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) btn.addEventListener(ev, onRelease);
  btn.addEventListener('keyup', (e) => {
    if ([' ', 'Enter'].includes(e.key)) onRelease();
  });
  btn.addEventListener('contextmenu', (e) => {
    if (pttMode) e.preventDefault();
  });
}

const RELEASE_TAIL_MS = 350; // the end of the last word arrives after the finger is up

bindHold(mainButton, () => {
  clearTimeout(releaseTimer); // a new press inside the tail continues the hold
  if (pttHolding) return;
  pttHolding = true;
  navigator.vibrate?.(15);
  if (session.active && recorder.running) {
    void recorder.resume();
    renderUi();
  } else {
    void run(startListening);
  }
}, () => {
  if (!pttHolding) return;
  clearTimeout(releaseTimer);
  releaseTimer = setTimeout(() => {
    pttHolding = false;
    session.endUtterance(); // else the server waits for the rest of the sentence
    renderUi();
  }, RELEASE_TAIL_MS);
});

/* ---------- face to face ---------- */

function setFaceOpen(open) {
  if (open === faceOpen) return;
  stopSpeech();
  cancelStart();
  if (open && simulMode) {
    setListenMode('auto');
    showNotice({ code: 'simul-off', title: t().simulOffTitle, hint: t().simulOffText, action: null });
  }
  faceOpen = open;
  document.body.classList.toggle('view-split', open);
  if (open) {
    // The halves work turn by turn, so the shared microphone waits. The session stays.
    if (!session.stopped) micMuted = true;
    micActive = false;
    if (activeEngine === 'gpt-live') {
      gptSession.setMicMuted(true);
      if (gptSession.cameraEnabled) void gptSession.setCameraEnabled(false);
    }
    faceView.fit();
  } else {
    dualSpeaker.deactivate();
    if (faceSpeaker) gptSession.setMicMuted(true);
    faceSpeaker = null;
    hideNotice('simul-off');
    turnView.scrollToEnd();
  }
  renderViewSwitch();
  renderUi();
}

function renderViewSwitch() {
  const btn = $('#toggleSplitViewBtn');
  const label = faceOpen ? t().chatBtn : t().faceBtn;
  btn.setAttribute('aria-pressed', String(faceOpen));
  btn.setAttribute('aria-label', label);
  btn.title = label;
  btn.querySelector('span').textContent = label;
  fitPairNames(); // the header has less room face to face
  setIcon(btn, faceOpen ? 'chat' : 'faces');
  $('#flipRow').hidden = !faceOpen;
}

$('#toggleSplitViewBtn').addEventListener('click', () => setFaceOpen(!faceOpen));
$('#flipPartnerBtn').addEventListener('click', (e) => {
  const flipped = !document.body.classList.toggle('no-flip');
  e.currentTarget.setAttribute('aria-checked', String(flipped));
});

async function startTalk(side, isOld = () => false) {
  clearTimeout(textTimer);
  textOnly = false;
  if (activeEngine === 'gpt-live') {
    if (faceSpeaker !== side) finishInput(); // the words so far belong to the person before
    faceSpeaker = side;
    await startListening();
    return;
  }
  if (!session.stopped) session.stop();
  micMuted = false;
  micActive = false; // the shared session has to be started again by its own button
  await ensureMicRunning();
  if (isOld()) return;
  await dualSpeaker.activateSpeaker(side);
}

function stopTalk() {
  stopSpeech();
  lastUse = Date.now();
  if (activeEngine === 'gpt-live') {
    finishInput();
    faceSpeaker = null;
    gptSession.setMicMuted(true);
  } else {
    dualSpeaker.deactivate();
  }
  renderUi();
}

function onTalkButton(side) {
  const uiCase = getUiCase();
  const look = uiLook(uiCase);
  if (look === 'error') {
    if (side === 'A') onMainButton();
    return;
  }
  if (pttMode) return;
  if (look === 'connecting') {
    if (side === 'A') endSession();
    return;
  }
  if (activeTalker() === side) stopTalk();
  else void run((isOld) => startTalk(side, isOld));
}

for (const side of ['A', 'B']) {
  talkButtons[side].addEventListener('click', () => onTalkButton(side));
  bindHold(talkButtons[side], () => {
    if (pttHoldSpeaker === side) clearTimeout(releaseTimer);
    if (pttHoldSpeaker) return;
    pttHoldSpeaker = side;
    navigator.vibrate?.(15);
    void run(async (isOld) => {
      await startTalk(side, isOld);
      if (isOld() || pttHoldSpeaker === side) return;
      stopTalk(); // released before the session was ready: what was said is already on its way
      dualSpeaker.sessions[side].endUtterance();
    });
  }, () => {
    if (pttHoldSpeaker !== side) return;
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(() => {
      if (pttHoldSpeaker !== side) return;
      pttHoldSpeaker = null;
      stopTalk();
    }, RELEASE_TAIL_MS);
  });
}

function updateMicMeter(rms) {
  const talker = activeTalker();
  const live = document.body.dataset.ui === 'listening';
  showLoudness($('#micVoiceEq'), rms, live && !faceOpen);
  for (const side of ['A', 'B']) {
    showLoudness(talkButtons[side].querySelector('.voice-eq'), rms, live && talker === side);
  }
}

/* ---------- sheets and dialogs ---------- */

for (const sheet of [moreSheet, phraseSheet, showCard, $('#loginSheet'), $('#keySheet'), $('#lastPhoto')]) {
  sheet.addEventListener('click', (e) => {
    if (e.target === sheet || e.target.closest('[data-close-sheet]')) sheet.close();
  });
}
attachPullToClose(moreSheet.querySelector('header'), () => moreSheet.close());
attachPullToClose(phraseSheet.querySelector('header'), () => phraseSheet.close());

$('#moreBtn').addEventListener('click', () => {
  updateCostBadge();
  moreSheet.showModal();
  moreSheet.scrollTop = 0;
});

function bindSegment(id, getValue, onPick) {
  const seg = $(id);
  seg.addEventListener('change', (e) => onPick(e.target.value));
  return () => {
    for (const input of seg.querySelectorAll('input')) input.checked = input.value === String(getValue());
  };
}

const renderTone = bindSegment('#quickToneBtn', () => tonePref, (value) => {
  tonePref = value;
  safeSet(TONE_KEY, tonePref);
  restartForLanguageChange();
});
const renderSpeed = bindSegment('#speedBtn', () => playbackRate, (value) => {
  playbackRate = player.setPlaybackRate(Number(value));
  gptSession.setPlaybackRate(playbackRate);
  guide.session.setPlaybackRate(playbackRate);
  savePlaybackRateSetting(playbackRate);
});
const renderEngine = bindSegment('#engineSwitch', () => activeEngine, (value) => void switchEngine(value));

function applyOutputMuted() {
  player.setMuted(outputMuted);
  gptSession.setOutputMuted(outputMuted);
  guide.session.setOutputMuted(outputMuted);
  $('#outputMuteButton').setAttribute('aria-checked', String(!outputMuted));
}
applyOutputMuted();
$('#outputMuteButton').addEventListener('click', () => {
  outputMuted = !outputMuted;
  safeSet(MUTED_KEY, String(outputMuted));
  applyOutputMuted();
});

function renderEngineUi() {
  renderEngine();
  $('#cameraRow').hidden = guideOpen || activeEngine !== 'gpt-live';
  renderListenMode();
  updateActiveModelBadge();
}

async function switchEngine(next) {
  if (next === activeEngine && !backup) return;
  if (configLoaded && !hasKeyFor(next)) { // the choice counts as soon as its key is there
    renderEngineUi();
    keySheet.open(() => void switchEngine(next), serviceOf(next), { isNeeded: true });
    return;
  }
  endSession();
  activeEngine = next;
  safeSet(ENGINE_KEY, activeEngine);
  if (activeEngine === 'gpt-live' && (pttMode || simulMode)) setListenMode('auto');
  renderEngineUi();
  renderUi();
}

async function setCamera(enabled) {
  if (enabled && faceOpen) setFaceOpen(false);
  try {
    await gptSession.setCameraEnabled(enabled);
  } catch (err) {
    moreSheet.close();
    showCameraNotice(err, openCameraAgain);
  }
}
$('#cameraToggleBtn').addEventListener('click', () => void setCamera(!gptSession.cameraEnabled));
$('#cameraCloseBtn').addEventListener('click', () => void setCamera(false));
$('#cameraFlipBtn').addEventListener('click', async () => {
  try {
    await gptSession.flipCamera();
  } catch (err) {
    showCameraNotice(err, openCameraAgain);
  }
});

$('#exportChatBtn').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  if (!historyTurns.length) {
    moreSheet.close();
    showNotice({ code: 'export-empty', title: t().exportEmpty, hint: '', action: null });
    return;
  }
  const md = formatHistoryMarkdown(historyTurns, { nameOf, labels: t().exportLabels });
  const name = `live-translator-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.md`;
  try {
    await saveFile(new File([md], name, { type: 'text/markdown' }));
  } catch (err) {
    if (err?.name !== 'AbortError') flashLabel(btn, t().camSaveFailed); // closing the sheet is no failure
    return;
  }
  confirmTap(btn);
  flashLabel(btn, t().exportedToast);
});

/** Deletes only at the second tap within three seconds. */
function onSecondTap(btn, action) {
  let armedUntil = 0;
  btn.addEventListener('click', () => {
    if (Date.now() > armedUntil) {
      armedUntil = Date.now() + 3000;
      flashLabel(btn, t().clearConfirm, 3000);
      return;
    }
    armedUntil = 0;
    action();
  });
}

onSecondTap($('#clearChatBtn'), () => {
  historyTurns = clearHistory();
  clearTexts();
  currentTurnPane = null;
  turnView.clear();
  guide.clear();
  lastPhoto = null;
  renderCamBar();
  feed.scrollTop = 0;
  $('#toLatestBtn').hidden = true;
  overlayChannel?.postMessage({ type: 'turnComplete' });
  moreSheet.close();
});

/* Full-screen text */
const SHOW_SIZES = [96, 84, 74, 64, 56, 48, 42, 36, 32, 28, 24].map((n) => `${n}px`);

function fitShowCard() {
  if (!showCard.open) return;
  fitText($('.show-page'), $('#showCardPrimary'), '--fit', SHOW_SIZES);
}

function openShowCard(turn) {
  cardTurn = turn;
  const p = $('#showCardPrimary');
  const lang = turn.pane === 'A' ? turn.langB : turn.langA;
  p.lang = lang;
  p.classList.toggle('me', turn.pane === 'A');
  layoutText(p, turn.output, lang);
  const meaning = $('#showCardMeaning'); // the traveler checks a sentence that a model wrote before showing it
  meaning.lang = turn.langA;
  meaning.textContent = turn.meaning || '';
  meaning.hidden = !turn.meaning;
  $('#showCardReplayBtn').hidden = !canReplay(turn);
  $('#showCardContent').classList.remove('flip');
  $('#showCardFlipBtn').setAttribute('aria-pressed', 'false');
  showCard.showModal();
  fitShowCard();
}
window.addEventListener('resize', fitShowCard);
$('#showCardFlipBtn').addEventListener('click', (e) => {
  const flipped = $('#showCardContent').classList.toggle('flip');
  e.currentTarget.setAttribute('aria-pressed', String(flipped));
});
$('#showCardReplayBtn').addEventListener('click', () => void replay(cardTurn));
$('#showCardCopyBtn').addEventListener('click', (e) => void copyText(cardTurn.output, e.currentTarget));
$('#showCardCloseBtn').addEventListener('click', () => showCard.close());

/* Settings, glossary and install dialogs */
const overlays = [$('#audioOverlay'), $('#glossaryOverlay'), $('#installOverlay')];
let overlayReturnFocus = null;

function openOverlay(overlay) {
  moreSheet.close();
  overlayReturnFocus = document.activeElement;
  app.inert = true;
  overlay.classList.remove('hidden');
  overlay.querySelector('.modal-close').focus();
}

function closeOverlay(overlay) {
  if (overlay.classList.contains('hidden')) return;
  overlay.classList.add('hidden');
  app.inert = false;
  (overlayReturnFocus?.isConnected ? overlayReturnFocus : $('#moreBtn')).focus();
}

for (const overlay of overlays) {
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('.modal-close')) closeOverlay(overlay);
  });
  attachPullToClose(overlay.querySelector('.modal'), () => closeOverlay(overlay));
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('#keySheet').open) return; // it lies above the settings and closes itself
  overlays.forEach(closeOverlay);
  closeAllLangDropdowns();
  if (document.querySelector('dialog[open]')) return;
  closeCamBig();
  if (document.body.classList.contains('cam-bare')) toggleBare();
});

/* ---------- phrases and typing ---------- */

function renderPhrases() {
  const cats = getTravelCategories(uiLang);
  const tabs = $('#phraseCatTabs');
  tabs.querySelectorAll('.phrase-cat-btn').forEach((el) => el.remove());
  for (const cat of cats) {
    const active = cat.id === activePhraseCat;
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(active));
    tab.className = `phrase-cat-btn${active ? ' is-active' : ''}`;
    tab.textContent = cat.label;
    tab.addEventListener('click', () => {
      activePhraseCat = cat.id;
      renderPhrases();
      tabs.querySelector('.is-active').focus();
    });
    tabs.append(tab);
  }
  phraseTabMark ??= attachTabMark(tabs, '.phrase-cat-btn.is-active');
  requestAnimationFrame(() => phraseTabMark.sync());

  renderKit();
  $('#phraseChips').replaceChildren(...cats.find((c) => c.id === activePhraseCat).phrases.map((phrase) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'phrase-chip';
    btn.textContent = phrase;
    btn.addEventListener('click', () => {
      phraseSheet.close();
      const { langA, langB } = pair();
      const fixed = fixedPhrase(phrase, langA, langB);
      if (fixed) showReady(fixed.mine, fixed.theirs);
      else translateText(phrase);
    });
    return btn;
  }));
}

/** Above the phrases: numbers to call in an emergency, and the price in won where people pay. */
function renderKit() {
  const { langA, langB } = pair();
  const calls = activePhraseCat === 'emergency' ? emergencyCalls(langA, langB, uiLang) : [];
  $('#emergencyCalls').hidden = !calls.length;
  $('#emergencyCalls').replaceChildren(...calls.map(({ label, tel, href }) => {
    const link = Object.assign(document.createElement('a'), { href });
    link.append(
      Object.assign(document.createElement('span'), { textContent: label }),
      Object.assign(document.createElement('b'), { textContent: tel }),
    );
    return link;
  }));

  const currency = moneyOf(langB);
  $('#wonCalc').hidden = langA !== 'ko' || !currency || !['food', 'shopping'].includes(activePhraseCat);
  if ($('#wonCalc').hidden) return;
  const money = new Intl.DisplayNames([uiLang], { type: 'currency' }).of(currency);
  $('#wonPriceLabel').textContent = t().wonPrice.replace('{money}', money);
  const people = $('#wonPeople');
  const chosen = people.value || '1';
  people.replaceChildren(...Array.from({ length: 10 }, (_, i) => new Option(t().wonPerson.replace('{n}', i + 1), i + 1)));
  people.value = chosen;
  void showWon();
}

async function showWon() {
  const input = $('#wonPrice').value;
  const rates = await loadRates();
  if (input !== $('#wonPrice').value) return; // a newer digit has its own answer
  const bill = rates && splitBill(input, Number($('#wonPeople').value), moneyOf(pair().langB), rates);
  let text = '';
  if (!rates) text = t().wonNoRate;
  else if (bill) text = bill.each ? t().wonEach.replace('{each}', bill.each).replace('{total}', bill.total) : t().wonTotal.replace('{total}', bill.total);
  $('#wonResult').textContent = text;
}
for (const type of ['input', 'change']) $('#wonCalc').addEventListener(type, () => void showWon());
$('#wonCalc').addEventListener('submit', (e) => {
  e.preventDefault();
  $('#wonPrice').blur(); // closes the keyboard, so that the result and the phrases are seen
});

$('#togglePhraseDrawerBtn').addEventListener('click', () => {
  phraseSheet.showModal();
  phraseSheet.querySelector('[data-close-sheet]').focus(); // not the input: the keyboard would hide the phrases
  renderPhrases();
});

$('#textTranslateForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('#textTranslateInput');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  phraseSheet.close();
  translateText(text);
});
$('#textTranslateInput').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  $('#textTranslateForm').requestSubmit();
});

/* ---------- settings ---------- */

const keySheet = createKeySheet({
  sheet: $('#keySheet'),
  strings: t,
  getServer: () => ({
    openai: { model: serverConfig.openaiLiveModel, hasKey: serverConfig.hasOpenAiKey },
    gemini: { model: serverConfig.liveModel, hasKey: serverConfig.hasKey },
  }),
  onChange: () => {
    refreshKeyStatus();
    if (blockingError.startsWith('key-')) clearFailure();
    if (!hasNoKey()) hideNotice('no-keys');
    fitEngine();
    if (guideOpen && !textCamera.on && !hasNoKey()) { // the key may have been asked for by something else
      hideNotice('cam-text');
      syncTextCamera();
    }
    renderUi();
  },
});

function refreshKeyStatus() {
  keySheet.refresh();
  const names = [['gpt-live', 'OpenAI'], ['gemini', 'Gemini']].filter(([engine]) => hasKeyFor(engine)).map(([, name]) => name);
  $('#keySummary').textContent = names.length ? t().keysNow(names.join(', ')) : t().keyNone;
}

const serviceOf = (engine) => (engine === 'gemini' ? 'gemini' : 'openai');

/** The place that repairs the failure on the screen: the keys, or the microphone in the settings. */
function openBlockedSettings() {
  if (!blockingError.startsWith('key-')) openSettings();
  else keySheet.open(retry, guideOpen ? 'openai' : serviceOf(activeEngine), { isNeeded: guideOpen, wasRefused: blockingError === 'key-rejected' });
}

$('#openKeysBtn').addEventListener('click', () => keySheet.open());

async function populateAudioDevices() {
  const inSel = $('#audioInputSelect');
  const outSel = $('#audioOutputSelect');
  if (!inSel || !outSel) return;
  const savedMic = safeGet(MIC_DEVICE_KEY, '');
  const savedSpk = safeGet(SPEAKER_DEVICE_KEY, '');

  inSel.innerHTML = '';
  outSel.innerHTML = '';
  inSel.add(new Option(t().defaultMic, ''));
  outSel.add(new Option(t().defaultSpeaker, ''));

  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    let micIdx = 1;
    let spkIdx = 1;
    for (const dev of devices) {
      if (dev.kind === 'audioinput') {
        const opt = document.createElement('option');
        opt.value = dev.deviceId;
        opt.textContent = dev.label || `${t().micLabel} ${micIdx++}`;
        if (dev.deviceId === savedMic) opt.selected = true;
        inSel.appendChild(opt);
      } else if (dev.kind === 'audiooutput') {
        const opt = document.createElement('option');
        opt.value = dev.deviceId;
        opt.textContent = dev.label || `${t().speakerLabel} ${spkIdx++}`;
        if (dev.deviceId === savedSpk) opt.selected = true;
        outSel.appendChild(opt);
      }
    }
  } catch {
    /* ignore permission errors before first mic grant */
  }
}

function openSettings() {
  $('#gptVoiceSelect').value = gptVoicePref;
  $('#eagernessSelect').value = speechEagernessPref;
  $('#uiLangSelect').value = uiLangPref;
  $('#budgetLimitInput').value = String(costTracker.limitUsd);
  $('#settingsGlossaryRoutingSelect').value = glossaryRoutingMode;
  $('#halfDuplexToggle').checked = halfDuplexGate.enabled;
  $('#halfDuplexToggle').disabled = activeEngine === 'gpt-live';
  $('#halfDuplexNote').hidden = activeEngine !== 'gpt-live';
  $('#noiseGateToggle').checked = noiseGate.enabled;
  $('#motionIntensitySelect').value = motionIntensityPref;
  void populateAudioDevices();
  refreshKeyStatus();
  $('.advanced').open = false;
  openOverlay($('#audioOverlay'));
}

$('#openAudio').addEventListener('click', () => openSettings());

$('#resetCostBtn').addEventListener('click', () => {
  costTracker.reset();
  hideNotice('budget');
});

$('#applyAudio').addEventListener('click', async () => {
  const before = JSON.stringify(getSessionSettings());
  safeSet(VOICE_KEY, $('#voiceSelect').value);
  gptVoicePref = $('#gptVoiceSelect').value || DEFAULT_GPT_VOICE;
  safeSet(GPT_VOICE_KEY, gptVoicePref);
  speechEagernessPref = $('#eagernessSelect').value || 'medium';
  safeSet(EAGERNESS_KEY, speechEagernessPref);
  const nextMic = $('#audioInputSelect').value;
  const micChanged = nextMic !== safeGet(MIC_DEVICE_KEY, '');
  safeSet(MIC_DEVICE_KEY, nextMic);
  const nextSpk = $('#audioOutputSelect').value;
  const spkChanged = nextSpk !== safeGet(SPEAKER_DEVICE_KEY, '');
  safeSet(SPEAKER_DEVICE_KEY, nextSpk);

  uiLangPref = $('#uiLangSelect').value;
  safeSet(UI_LANG_KEY, uiLangPref);
  uiLang = uiLangPref === 'auto' ? detectBrowserUiLang() : uiLangPref;

  costTracker.setLimitUsd(Number($('#budgetLimitInput').value));
  setGlossaryRouting($('#settingsGlossaryRoutingSelect').value);
  halfDuplexGate.setEnabled($('#halfDuplexToggle').checked);
  saveHalfDuplexSetting(halfDuplexGate.enabled);
  noiseGate.setEnabled($('#noiseGateToggle').checked);
  saveNoiseGateSetting(noiseGate.enabled);
  motionIntensityPref = setMotionIntensity($('#motionIntensitySelect').value);

  const needsRestart = before !== JSON.stringify(getSessionSettings());
  closeOverlay($('#audioOverlay'));
  if (blockingError === 'mic-device') clearFailure();
  renderAllTexts();

  try {
    if (spkChanged) {
      if (player.context) await player.init([nextSpk]); // the empty name is the default speaker
      await applySavedSpeaker();
    }
    if (micChanged && recorder.running) {
      await recorder.stop();
      await ensureMicRunning();
    }
  } catch (err) {
    fail(err);
    return;
  }
  if (needsRestart) restartForLanguageChange();
});

/** The voice of both calls comes out of the chosen speaker. */
const applySavedSpeaker = () => Promise.all([gptSession, guide.session].map((call) => call.setOutputDevice(safeGet(SPEAKER_DEVICE_KEY, ''))));

/** The settings that a running session reads only at its start. */
function getSessionSettings() {
  return [safeGet(VOICE_KEY, ''), gptVoicePref, speechEagernessPref, glossaryRoutingMode, activeEngine === 'gpt-live' ? safeGet(MIC_DEVICE_KEY, '') : ''];
}

/* ---------- owner login (hosted app only) ---------- */

let afterLogin = retry;
function openLogin(then = retry) {
  afterLogin = then;
  $('#loginError').textContent = '';
  $('#loginPassword').value = '';
  $('#loginSheet').showModal();
  $('#loginPassword').focus();
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const button = $('#loginSubmit');
  button.disabled = true;
  $('#loginError').textContent = '';
  try {
    const resp = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: $('#loginPassword').value }),
    });
    if (resp.ok) {
      serverConfig = { ...serverConfig, loginRequired: false };
      renderLogout();
      if (!configLoaded) void loadConfig();
      $('#loginPassword').value = '';
      $('#loginSheet').close();
      afterLogin();
      if (guideOpen && !textCamera.on) syncTextCamera(); // the login may have been asked for by something else
      return;
    }
    $('#loginError').textContent = { 401: t().loginWrong, 429: t().loginLimited, 503: t().loginUnavailable }[resp.status] || t().loginFailed;
  } catch {
    $('#loginError').textContent = t().loginFailed;
  } finally {
    button.disabled = false;
  }
});

/** Only the hosted app has a login. */
function renderLogout() {
  $('#logoutRow').hidden = serverConfig.loginRequired !== false;
}

$('#logoutBtn').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  const resp = await fetch('/api/login', { method: 'DELETE' }).catch(() => null);
  if (!resp?.ok) {
    flashLabel(btn, t().logoutFailed, 3000);
    return;
  }
  serverConfig = { ...serverConfig, loginRequired: true };
  renderLogout();
  closeOverlay($('#audioOverlay'));
  if (guideOpen) void setGuideCamera(false);
  lastAction = null;
  fail(new Error('login required'));
  announce(t().logoutDone);
});

/* ---------- glossary ---------- */

function renderGlossaryTable(pairs) {
  $('#glossaryCount').textContent = String(pairs.length);
  const list = $('#glossaryList');
  if (!pairs.length) {
    const empty = document.createElement('p');
    empty.className = 'glossary-empty';
    empty.textContent = t().glossaryEmpty;
    list.replaceChildren(empty);
    return;
  }
  const table = document.createElement('table');
  table.className = 'glossary-table';
  const addRow = (parent, tag, values) => {
    const tr = document.createElement('tr');
    for (const value of values) {
      const cell = document.createElement(tag);
      cell.textContent = value;
      tr.append(cell);
    }
    parent.append(tr);
  };
  addRow(table.createTHead(), 'th', [t().glossarySource, t().glossaryTarget, t().glossaryDisplay]);
  const body = table.createTBody();
  for (const p of pairs) addRow(body, 'td', [p.source, p.target, p.transcription]);
  list.replaceChildren(table);
}

function setGlossary(pairs) {
  glossaryPairs = pairs;
  saveGlossaryToStorage(pairs);
  clearRewriters();
  renderGlossaryTable(pairs);
  $('#glossaryStatus').textContent = t().glossaryLoaded.replace('{n}', pairs.length);
}

function setGlossaryRouting(mode) {
  glossaryRoutingMode = mode;
  safeSet(GLOSSARY_ROUTING_KEY, mode);
  $('#glossaryRoutingSelect').value = mode;
  updateActiveModelBadge();
}

$('#openGlossary').addEventListener('click', () => {
  glossaryPairs ??= [];
  $('#glossaryEnabledToggle').checked = glossaryEnabled;
  $('#glossaryRoutingSelect').value = glossaryRoutingMode;
  $('#glossaryStatus').textContent = '';
  renderGlossaryTable(glossaryPairs);
  openOverlay($('#glossaryOverlay'));
});
/** Excel on a Korean computer writes CSV in its old code. Read as UTF-8, every Korean term would be broken without an error. */
function decodeCsv(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('euc-kr').decode(bytes);
  }
}

$('#glossaryFile').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    setGlossary(parseGlossaryCsv(decodeCsv(await file.arrayBuffer())));
  } catch {
    $('#glossaryStatus').textContent = t().glossaryError;
  }
  e.target.value = '';
});
onSecondTap($('#resetGlossary'), () => {
  setGlossary([]);
  $('#glossaryStatus').textContent = t().glossaryCleared;
});
$('#glossaryEnabledToggle').addEventListener('change', (e) => {
  glossaryEnabled = e.target.checked;
  safeSet(GLOSSARY_ENABLED_KEY, String(glossaryEnabled));
  clearRewriters();
  updateActiveModelBadge();
  restartForLanguageChange();
});
$('#glossaryRoutingSelect').addEventListener('change', (e) => {
  setGlossaryRouting(e.target.value);
  restartForLanguageChange();
});

$('#openOverlay').addEventListener('click', () => {
  window.open('/caption.html', 'live-translator-caption');
});

function populateVoices() {
  const select = $('#voiceSelect');
  const saved = safeGet(VOICE_KEY, DEFAULT_VOICE);
  select.innerHTML = '';
  for (const [name, tone] of Object.entries(VOICES)) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name ? `${name} (${tone})` : t().voiceMatch;
    if (name === saved) opt.selected = true;
    select.appendChild(opt);
  }

  const gptSelect = $('#gptVoiceSelect');
  if (gptSelect) {
    gptSelect.innerHTML = '';
    for (const name of GPT_LIVE_VOICES) {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      if (name === gptVoicePref) opt.selected = true;
      gptSelect.appendChild(opt);
    }
  }
}

/* ---------- cost ---------- */

function updateCostBadge(summary = costTracker.getSummary()) {
  const badge = $('#costBadge');
  if (badge.textContent !== summary.badgeText) badge.textContent = summary.badgeText;
  badge.classList.toggle('is-over-budget', summary.limitExceeded);
}

costTracker.addEventListener('change', ({ detail }) => updateCostBadge(detail));
costTracker.addEventListener('budget-alert', ({ detail }) => {
  showNotice({
    code: 'budget',
    title: t().budgetTitle,
    hint: t().budgetText.replace('{usd}', `$${detail.totalUsd.toFixed(2)}`),
    action: null,
  });
});

/* ---------- install ---------- */

function syncInstallUi() {
  const mode = pwaInstall.getMode();
  $('#installAppBtn').parentElement.hidden = mode === 'standalone';
  $('#installDirectWrap').classList.toggle('hidden', mode !== 'android-prompt');
}

async function install(btn) {
  const res = await pwaInstall.promptInstall();
  syncInstallUi();
  if (res.outcome === 'accepted') {
    confirmTap(btn);
    closeOverlay($('#installOverlay'));
  } else if (res.outcome === 'ios-guide' || res.outcome === 'manual') {
    openOverlay($('#installOverlay'));
  }
}
$('#installAppBtn').addEventListener('click', (e) => void install(e.currentTarget));
$('#installDirectBtn').addEventListener('click', (e) => void install(e.currentTarget));
pwaInstall.addEventListener('can-install', syncInstallUi);
pwaInstall.addEventListener('installed', () => {
  closeOverlay($('#installOverlay'));
  syncInstallUi();
});

/* ---------- startup ---------- */

function applyUrlShortcuts() {
  try {
    const params = new URLSearchParams(window.location.search);
    const langA = params.get('langA');
    const langB = params.get('langB');
    if (langA && CONVO_LANGUAGES[langA]) {
      sourceLangInput.value = langA;
      safeSet(SOURCE_LANG_KEY, langA);
    }
    if (langB && CONVO_LANGUAGES[langB]) {
      targetLangInput.value = langB;
      safeSet(TARGET_LANG_KEY, langB);
    }
    const eng = params.get('engine');
    if (eng === 'gpt-live' || eng === 'gemini') {
      activeEngine = eng;
      safeSet(ENGINE_KEY, eng);
    }
    if (params.get('view') === 'guide') setGuideOpen(true);
    if (params.get('camera') === '1' && activeEngine === 'gpt-live') {
      void setCamera(true);
    }
  } catch {
    /* ignore malformed query strings */
  }
}

/** Writes every text again. Used at the start and after a change of the interface language. */
function renderAllTexts() {
  applyUiLanguage(uiLang);
  populateVoices();
  syncLangDropdowns();
  renderViewSwitch();
  renderGuide();
  renderListenMode();
  renderTone();
  renderSpeed();
  renderPhrases();
  refreshKeyStatus();
  turnView.refresh();
  if (notice?.blocking) showNotice({ ...noticeFor(notice.code), blocking: true });
  else if (notice?.code === 'no-keys') welcome();
  renderUi();
}

function restoreHistory() {
  const { langA, langB } = pair();
  turnView.restore(historyTurns, (turn) => turn.langA === langA && turn.langB === langB);
  if (!turnView.isEmpty) turnView.scrollToEnd();
}

let configLoaded = false;

/** The keys and the login state of the server. A start without a signal tries again later. */
async function loadConfig() {
  if (configLoaded) return;
  try {
    const resp = await fetch('/api/config', { signal: AbortSignal.timeout(5000) });
    if (!resp.ok) return;
    serverConfig = { ...serverConfig, ...await resp.json() };
    configLoaded = true;
  } catch {
    return; // no signal, or static Vite only
  }
  fitEngine();
  updateActiveModelBadge();
  refreshKeyStatus();
  renderLogout();
  if (!serverConfig.loginRequired && hasNoKey() && !notice) welcome();
}

/** The first thing that a new user reads. */
function welcome() {
  showNotice({ code: 'no-keys', title: t().keysNeededTitle, hint: t().keysNeededText, action: 'settings', label: t().keysAddBtn, onAction: () => keySheet.open() });
}

const FRESH_MS = 10_000;
let shownAt = Date.now();
let buildReady = false;

/** Nothing that the traveler does now is lost by a new start of the page. */
const isUnused = () => !isLive() && !currentRun && !drainTimer && !guideOpen && !faceOpen && !gptSession.cameraEnabled && !speech && !notice && !lastPhoto
  && !$('#textTranslateInput').value
  && !document.querySelector('dialog[open], .modal-overlay:not(.hidden), .custom-select-dropdown.open');

/** A new version opens before the traveler begins, never in the middle of a use. */
function openNewBuild() {
  if (buildReady && isUnused() && (document.hidden || Date.now() - shownAt < FRESH_MS)) location.reload();
}

function watchBuilds() {
  const worker = navigator.serviceWorker;
  if (!worker) return;
  const hadBuild = Boolean(worker.controller); // else this is the first visit
  worker.addEventListener('controllerchange', () => {
    buildReady = hadBuild;
    openNewBuild();
  });
  worker.register('/sw.js').then((registration) => {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        shownAt = Date.now();
        void registration.update().catch(() => {});
      }
      openNewBuild();
    });
  }).catch(() => {});
}

function watchVoices() {
  if (typeof speechSynthesis === 'undefined') return;
  const update = () => {
    const before = voices.length;
    voices = speechSynthesis.getVoices();
    if (!before && voices.length) turnView.refresh(); // now the turns can offer to read aloud
  };
  update();
  speechSynthesis.addEventListener?.('voiceschanged', update);
}

function init() {
  gptSession.setPlaybackRate(playbackRate);
  guide.session.setPlaybackRate(playbackRate);
  void applySavedSpeaker();
  applyUrlShortcuts();
  renderAllTexts();
  renderEngineUi();
  syncInstallUi();
  restoreHistory();
  void populateAudioDevices();
  navigator.mediaDevices?.addEventListener?.('devicechange', () => void populateAudioDevices());
  updateCostBadge();
  setInterval(() => {
    if (isLive()) updateCostBadge();
  }, 1000);

  watchVoices();
  watchBuilds();
  wakeServer();
  void loadConfig();
}

init();
