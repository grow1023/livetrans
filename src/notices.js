// Turns a raw engine/browser error into something a traveler can act on.
// `action`: 'retry' | 'settings' | 'type' tells the notice bar which button to show.

const RULES = [
  ['login', (e, m) => /login required|APP_PASSWORD is not set/i.test(m)],
  ['mic-denied', (e, m) => e.name === 'NotAllowedError' || /NotAllowedError|permission (denied|dismissed)|not allowed by the user/i.test(m)],
  ['mic-missing', (e, m) => e.name === 'NotFoundError' || /NotFoundError|device not found/i.test(m)],
  ['mic-device', (e, m) => e.name === 'OverconstrainedError' || /OverconstrainedError/.test(m)],
  ['mic-busy', (e, m) => e.name === 'NotReadableError' || /NotReadableError|could not start (audio|video) source/i.test(m)],
  ['insecure', (e, m) => /reading 'getUserMedia'|mediaDevices (is )?undefined|undefined is not an object.*mediaDevices/i.test(m)],
  ['offline', (e, m, ctx) => ctx.online === false],
  ['busy', (e, m) => /too many|\b429\b|quota|resource.?exhausted|rate limit/i.test(m)],
  ['key-missing', (e, m) => /API_KEY is not (set|configured)|no (saved )?API key|API key is empty/i.test(m)],
  ['key-rejected', (e, m) => /API key not valid|invalid.{0,12}api.?key|incorrect api key|unauthenticated|access denied|denied access|reported as leaked|\b1008\b|\b40[13]\b|permission.?denied.*api/i.test(m)],
  ['server', (e, m) => /unreachable|failed to fetch|networkerror|load failed|timed out|timeout|disconnected|connection (error|closed|lost)|closed|HTTP 5\d\d/i.test(m)],
];

const TEXT = {
  ko: {
    'mic-denied': ['마이크를 쓸 수 없어요', '브라우저 주소창 옆 설정에서 마이크를 허용한 뒤 다시 시도해 주세요.', 'retry'],
    'mic-denied-app': ['마이크를 쓸 수 없어요', '휴대폰 설정에서 이 앱의 마이크를 허용한 뒤 다시 시도해 주세요.', 'retry'],
    login: ['비밀번호를 입력해 주세요', '이 기기에서 한 번만 입력하면 돼요.', 'login'],
    copy: ['복사하지 못했어요', '글자를 길게 눌러 직접 복사해 주세요.', null],
    'mic-missing': ['마이크를 찾지 못했어요', '마이크나 이어폰을 연결한 뒤 다시 시도해 주세요.', 'retry'],
    'mic-device': ['골라 둔 마이크가 연결되어 있지 않아요', '설정에서 다른 마이크를 골라 주세요.', 'settings'],
    'mic-busy': ['다른 앱이 마이크를 쓰고 있어요', '통화나 녹음 앱을 닫고 다시 시도해 주세요.', 'retry'],
    'mic-silent': ['마이크에 소리가 들어오지 않아요', '마이크가 가려져 있지 않은지 확인하거나 설정에서 다른 마이크를 골라 주세요.', 'settings'],
    insecure: ['이 주소에서는 마이크를 쓸 수 없어요', 'https로 시작하는 주소로 다시 열어 주세요.', null],
    offline: ['인터넷이 끊겼어요', '연결되면 자동으로 이어서 통역해요.', null],
    busy: ['지금은 사용량이 많아요', '잠시 뒤에 다시 시도해 주세요. 계속되면 API 키의 사용 한도와 잔액을 확인해 주세요.', 'retry'],
    'key-missing': ['API 키가 필요해요', '{key} 키를 넣으면 시작할 수 있어요.', 'settings'],
    'key-rejected': ['API 키가 거절됐어요', '{key} 키가 맞는지 확인해 주세요.', 'settings'],
    server: ['통역 서버에 연결하지 못했어요', '인터넷 상태를 확인하고 다시 시도해 주세요.', 'retry'],
    camera: ['카메라를 켜지 못했어요', '브라우저 주소창 옆 설정에서 카메라를 허용한 뒤 다시 시도해 주세요.', 'retry'],
    'camera-app': ['카메라를 켜지 못했어요', '휴대폰 설정에서 이 앱의 카메라를 허용한 뒤 다시 시도해 주세요.', 'retry'],
    'camera-busy': ['다른 앱이 카메라를 쓰고 있어요', '화상 통화나 카메라 앱을 닫고 다시 시도해 주세요.', 'retry'],
    'camera-missing': ['카메라를 찾지 못했어요', '카메라가 연결되어 있는지 확인하고 다시 시도해 주세요.', 'retry'],
    unknown: ['통역을 시작하지 못했어요', '다시 시도해 주세요. 계속되면 설정을 확인해 주세요.', 'retry'],
  },
  en: {
    'mic-denied': ['Microphone is blocked', 'Allow the microphone in the site settings next to the address bar, then try again.', 'retry'],
    'mic-denied-app': ['Microphone is blocked', 'Allow the microphone for this app in your phone settings, then try again.', 'retry'],
    login: ['Enter the password', 'You only need to do this once on this device.', 'login'],
    copy: ['Could not copy', 'Press and hold the text to copy it.', null],
    'mic-missing': ['No microphone found', 'Connect a microphone or headset, then try again.', 'retry'],
    'mic-device': ['The selected microphone is not connected', 'Choose another microphone in Settings.', 'settings'],
    'mic-busy': ['Another app is using the microphone', 'Close the call or recording app, then try again.', 'retry'],
    'mic-silent': ['No sound from the microphone', 'Check that it is not covered, or choose another one in Settings.', 'settings'],
    insecure: ['The microphone does not work on this address', 'Open the app with an address that starts with https.', null],
    offline: ['You are offline', 'Interpreting continues when the connection is back.', null],
    busy: ['The service is busy', 'Wait a moment, then try again. If it continues, check the limit and balance of your API key.', 'retry'],
    'key-missing': ['An API key is needed', 'Add a key for the {key} to start.', 'settings'],
    'key-rejected': ['The API key was rejected', 'Check your key for the {key}.', 'settings'],
    server: ['Could not reach the interpreter', 'Check your connection, then try again.', 'retry'],
    camera: ['The camera did not start', 'Allow the camera in the site settings next to the address bar, then try again.', 'retry'],
    'camera-app': ['The camera did not start', 'Allow the camera for this app in your phone settings, then try again.', 'retry'],
    'camera-busy': ['Another app is using the camera', 'Close the video call or camera app, then try again.', 'retry'],
    'camera-missing': ['No camera found', 'Check that a camera is connected, then try again.', 'retry'],
    unknown: ['Interpreting did not start', 'Try again. If it keeps happening, check Settings.', 'retry'],
  },
};

export function classifyError(err, { online = globalThis.navigator?.onLine } = {}) {
  const e = err && typeof err === 'object' ? err : { message: String(err ?? '') };
  const message = String(e.message || '');
  return RULES.find(([, test]) => test(e, message, { online }))?.[0] || 'unknown';
}

/** `key` names the service whose API key is meant. `installed` is true in the home screen app, which has no address bar. */
export function getNotice(code, uiLang = 'ko', { key = 'API', installed = false } = {}) {
  const dict = TEXT[uiLang === 'ko' ? 'ko' : 'en'];
  const [title, hint, action] = (installed && dict[`${code}-app`]) || dict[code] || dict.unknown;
  return { code: dict[code] ? code : 'unknown', title, hint: hint.replace('{key}', key), action };
}
