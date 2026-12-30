// One value decides what the header, the main button, and both talk buttons say.
// Keep it pure: main.js collects the facts, this file names the case.
import { writtenBy } from './engine/lang-classifier.js';

const KEY_CODES = new Set(['key-missing', 'key-rejected']);
const SETTINGS_CODES = new Set(['mic-device']);
const SERVER_CODES = new Set(['server', 'busy', 'unknown']);
const LOGIN_CODE = 'login';
const isBusy = (s) => s === 'CONNECTING';
const isAgain = (s) => s === 'RECONNECTING';

// case -> body[data-ui]
const LOOK = {
  idleGuide: 'idle', idle: 'idle', idleSimul: 'idle', holdReady: 'idle',
  askingMic: 'connecting', connecting: 'connecting', reconnecting: 'connecting',
  playing: 'playing',
  listening: 'listening', listeningMe: 'listening', listeningPartner: 'listening', holding: 'listening',
  paused: 'paused',
  micOff: 'error', serverOff: 'error', needsSettings: 'error', needsLogin: 'error', needsKey: 'error', offline: 'error',
};

/**
 * @param f.error blocking notice code or ''
 * @param f.online browser is online
 * @param f.connection engine state: DISCONNECTED | CONNECTING | CONNECTED | PENDING_RECONNECT | RECONNECTING | ERROR
 * @param f.live a session exists (started and not ended)
 * @param f.starting the start was pressed, but no audio is captured yet
 * @param f.askingMic the browser is waiting for the user to allow the microphone
 * @param f.hearing the microphone sends audio to the session
 * @param f.playing the translation is heard now and the microphone waits, so it does not hear itself
 * @param f.retrying an automatic reconnect is scheduled
 * @param f.guide the travel companion is open
 * @param f.speaker 'A' | 'B' | null, who is speaking now
 */
export function resolveUiCase(f) {
  if (f.live && f.online === false) return 'offline';
  if (f.error === 'offline') return 'offline';
  if (f.error === LOGIN_CODE) return 'needsLogin';
  if (KEY_CODES.has(f.error)) return 'needsKey';
  if (SETTINGS_CODES.has(f.error)) return 'needsSettings';
  if (SERVER_CODES.has(f.error)) return 'serverOff';
  if (f.error) return 'micOff';
  if (f.askingMic) return 'askingMic';
  if (f.retrying || (f.live && isAgain(f.connection))) return 'reconnecting';
  if (f.starting || (f.live && isBusy(f.connection))) return 'connecting';
  // Never say "listening" while no connection can carry the voice.
  if (f.live && f.hearing && !['CONNECTED', 'PENDING_RECONNECT'].includes(f.connection)) return 'connecting';
  if (f.holdMode) return f.holding && f.hearing ? 'holding' : 'holdReady';
  if (f.live && f.hearing && f.playing) return 'playing';
  if (f.live && f.hearing) return f.speaker === 'A' ? 'listeningMe' : f.speaker === 'B' ? 'listeningPartner' : 'listening';
  if (f.live) return 'paused';
  if (f.guide) return 'idleGuide';
  return f.simul ? 'idleSimul' : 'idle';
}

export const uiLook = (uiCase) => LOOK[uiCase] || 'idle';

// [status text, main button label, sub-line]
const TEXT = {
  ko: {
    idle: ['대기 중', '통역 시작', '한 번 누르면 양쪽 말을 들어요'],
    idleGuide: ['카메라', '말로 물어보기', '화면을 같이 보고 대답해요'],
    idleSimul: ['대기 중', '동시통역 시작', '말이 끝나기 전에 바로 통역해요'],
    askingMic: ['마이크 확인 중', '마이크를 허용해 주세요', '브라우저가 물어보면 허용을 눌러 주세요'],
    connecting: ['연결 중', '연결하고 있어요', '잠시만 기다려 주세요'],
    reconnecting: ['다시 연결 중', '다시 연결하고 있어요', '지금까지의 대화는 그대로 있어요'],
    listening: ['듣는 중', '듣고 있어요', '누르면 잠깐 멈춰요'],
    listeningMe: ['듣는 중', '내 말 듣는 중', '누르면 잠깐 멈춰요'],
    listeningPartner: ['듣는 중', '상대 말 듣는 중', '누르면 잠깐 멈춰요'],
    playing: ['통역 중', '통역을 들려드려요', '누르면 멈추고 바로 들어요'],
    paused: ['잠깐 멈춤', '이어서 통역하기', '지금은 듣지 않아요'],
    holdReady: ['준비됨', '누르고 말하기', '누르는 동안만 들어요'],
    holding: ['듣는 중', '말해 주세요', '손을 떼면 통역해요'],
    micOff: ['마이크 꺼짐', '마이크 꺼짐', '눌러서 다시 시도'],
    serverOff: ['연결 안 됨', '연결 안 됨', '눌러서 다시 시도'],
    needsSettings: ['연결 안 됨', '통역을 시작할 수 없어요', '눌러서 설정 열기'],
    needsLogin: ['로그인 필요', '비밀번호가 필요해요', '눌러서 입력하기'],
    needsKey: ['API 키 필요', 'API 키가 필요해요', '눌러서 넣기'],
    offline: ['오프라인', '인터넷이 끊겼어요', '연결되면 이어서 통역해요'],
  },
  en: {
    idle: ['Ready', 'Start', 'One tap listens to both of you'],
    idleGuide: ['Camera', 'Ask out loud', 'Answers while it looks'],
    idleSimul: ['Ready', 'Start live mode', 'Translates before the sentence ends'],
    askingMic: ['Waiting for mic', 'Allow the microphone', 'Choose Allow when the browser asks'],
    connecting: ['Connecting', 'Connecting', 'One moment'],
    reconnecting: ['Reconnecting', 'Reconnecting', 'Your conversation is still here'],
    listening: ['Listening', 'Listening', 'Tap to pause'],
    listeningMe: ['Listening', 'Listening to you', 'Tap to pause'],
    listeningPartner: ['Listening', 'Listening to your partner', 'Tap to pause'],
    playing: ['Interpreting', 'Playing the translation', 'Tap to stop and listen'],
    paused: ['Paused', 'Continue', 'Not listening now'],
    holdReady: ['Ready', 'Hold to talk', 'Listens only while you hold'],
    holding: ['Listening', 'Speak now', 'Release to translate'],
    micOff: ['Mic off', 'Mic off', 'Tap to try again'],
    serverOff: ['Not connected', 'Not connected', 'Tap to try again'],
    needsSettings: ['Not connected', 'Cannot start', 'Tap to open Settings'],
    needsLogin: ['Login needed', 'Password needed', 'Tap to enter it'],
    needsKey: ['API key needed', 'API key needed', 'Tap to add it'],
    offline: ['Offline', 'You are offline', 'Continues when you are back online'],
  },
};

export function uiCaseText(uiCase, uiLang = 'ko') {
  const [status, label, sub] = TEXT[uiLang === 'ko' ? 'ko' : 'en'][uiCase];
  return { status, label, sub };
}

/**
 * State of one talk button in the face-to-face view.
 * @returns {{look: 'normal'|'live'|'other'|'busy'|'blocked', label: string, sub: string}}
 */
export function talkButtonState(side, { uiCase, activeSpeaker, holdMode, strings: t }) {
  if (uiLook(uiCase) === 'error') {
    const sub = side === 'B' ? t.wait : uiCase === 'offline' ? '' : t.retry;
    const label = uiCase === 'micOff' ? t.micOff : t.noLink;
    return { look: 'blocked', label, sub: sub === label ? '' : sub };
  }
  if (uiLook(uiCase) === 'connecting') return { look: 'busy', label: t.connecting, sub: t.connecting === t.wait ? '' : t.wait };
  if (activeSpeaker === side) return { look: 'live', label: t.listening, sub: holdMode ? t.release : t.stop };
  if (activeSpeaker) return { look: 'other', label: t.other, sub: t.takeTurn };
  return holdMode ? { look: 'normal', label: t.hold, sub: t.release } : { look: 'normal', label: t.press, sub: t.speakIn };
}

/** The large text of one half while it has no translation yet. It must agree with the talk button. */
export function halfGuide(side, look, { uiCase, holdMode, strings: t }) {
  if (look === 'blocked') return uiCase !== 'micOff' ? t.noLinkGuide : side === 'A' ? t.allowMic : t.blocked;
  if (look === 'live') return holdMode ? t.liveHold : t.live;
  if (look === 'other') return t.other;
  if (look === 'busy') return t.wait;
  return holdMode ? t.holdGuide : t.guide;
}

/* ---------- reconnect ---------- */

/** A session that works, or one that is still opening, must not be opened a second time: it is paid and has a memory. */
export const needsReconnect = (session) => !session.stopped && (session.state === 'ERROR' || Boolean(session.isCutOff));

/** The app's own server was not reached, so the other engine would not be reached either. */
export const isNetworkFault = (message) => /failed to fetch|load failed|networkerror|unreachable|TimeoutError/i.test(String(message || ''));

/* ---------- whose words are these ---------- */

const LATIN_WORDS = 3; // "OK" or "Wi-Fi" is said in every language
const RUNS = /(?:\p{Script=Latin}\P{L}*)+|(?:\p{Script=Hangul}\P{L}*)+|(?:(?!\p{Script=Latin}|\p{Script=Hangul})\p{L}\P{L}*)+/gu;
const countLetters = (text) => (text.match(/\p{L}/gu) || []).length;

/** The side whose language the text clearly is, or ''. Latin letters count only from three words on. */
export function clearSide(text, langA, langB) {
  const latinOnly = !/(?!\p{Script=Latin})\p{L}/u.test(text);
  if (latinOnly && (text.match(/[\p{L}'’-]+/gu) || []).length < LATIN_WORDS) return '';
  const side = writtenBy(text, langA, langB);
  // "Do you want 김치 with that": one foreign word does not make it a sentence of the other person.
  const lettersOf = (who) => countLetters((text.match(RUNS) || []).filter((run) => writtenBy(run, langA, langB) === who).join(''));
  return side && lettersOf(side) >= lettersOf(side === 'A' ? 'B' : 'A') ? side : '';
}

const SENTENCE_END = /[!?。？！…]|\.(?!\d)/u;

/**
 * Two people spoke within one second and their words came as one text: [words of the first, words of the second].
 * null when it is one person, also when that person only used a foreign word.
 */
export function splitSpeakers(text, langA, langB) {
  const runs = text.match(RUNS) || [];
  const tail = runs.at(-1) || '';
  let head = text.slice(0, text.length - tail.length);
  const gap = /\P{L}*$/u.exec(head)[0];
  const end = SENTENCE_END.exec(gap);
  if (end) head = head.slice(0, head.length - gap.length + end.index + end[0].length); // a number after it belongs to the answer
  const rest = text.slice(head.length);
  const [first, second] = [clearSide(head, langA, langB), clearSide(rest, langA, langB)];
  if (!first || !second || first === second) return null;
  if (runs.slice(0, -1).some((run) => clearSide(run, langA, langB) === second)) return null; // the same person goes on after a foreign word
  return countLetters(rest) >= (end ? 2 : 6) ? [head, rest] : null;
}
