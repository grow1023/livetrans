// Short guidance for each half of the face-to-face view, in the language of the person who reads it.
// [talk, listening, empty, guide]. A language without an entry falls back to English.

const STRINGS = {
  ko: ['말하기', '듣고 있어요', '번역이 여기에 나와요', '버튼을 누르고 말해 주세요'],
  ja: ['話す', '聞いています', 'ここに翻訳が表示されます', 'ボタンを押して話してください'],
  en: ['Speak', 'Listening', 'The translation appears here', 'Tap the button and speak'],
  zh: ['说话', '正在听', '翻译会显示在这里', '点一下按钮，然后说话'],
  'zh-Hant': ['說話', '正在聽', '翻譯會顯示在這裡', '點一下按鈕，然後說話'],
  es: ['Hablar', 'Escuchando', 'La traducción aparecerá aquí', 'Toque el botón y hable'],
  fr: ['Parler', 'À l’écoute', 'La traduction s’affichera ici', 'Touchez le bouton et parlez'],
  de: ['Sprechen', 'Ich höre zu', 'Die Übersetzung erscheint hier', 'Tippen Sie auf die Taste und sprechen Sie'],
  it: ['Parlare', 'In ascolto', 'La traduzione apparirà qui', 'Tocchi il pulsante e parli'],
  pt: ['Falar', 'Ouvindo', 'A tradução aparecerá aqui', 'Toque no botão e fale'],
  ru: ['Говорить', 'Слушаю', 'Перевод появится здесь', 'Нажмите кнопку и говорите'],
  vi: ['Nói', 'Đang nghe', 'Bản dịch sẽ hiện ở đây', 'Chạm vào nút rồi nói'],
  th: ['พูด', 'กำลังฟัง', 'คำแปลจะแสดงที่นี่', 'แตะปุ่มแล้วพูด'],
  id: ['Bicara', 'Mendengarkan', 'Terjemahan muncul di sini', 'Ketuk tombol lalu bicara'],
  ar: ['تحدث', 'جارٍ الاستماع', 'ستظهر الترجمة هنا', 'اضغط على الزر وتحدث'],
  hi: ['बोलें', 'सुन रहे हैं', 'अनुवाद यहाँ दिखेगा', 'बटन दबाएँ और बोलें'],
  ms: ['Bercakap', 'Sedang mendengar', 'Terjemahan akan dipaparkan di sini', 'Sila ketik butang dan bercakap'],
  fil: ['Magsalita', 'Nakikinig', 'Lalabas po rito ang salin', 'Pindutin po ang button at magsalita'],
  tr: ['Konuşun', 'Dinliyorum', 'Çeviri burada görünecek', 'Düğmeye dokunun ve konuşun'],
};

// [wait, hold, noLink] for the languages without a full record below.
const SHORT_EXTRA = {
  zh: ['请稍等', '按住说话', '无法连接'],
  'zh-Hant': ['請稍候', '按住說話', '無法連線'],
  es: ['Espere un momento, por favor', 'Mantenga pulsado y hable', 'No hay conexión'],
  fr: ['Veuillez patienter un instant', 'Maintenez appuyé et parlez', 'Connexion impossible'],
  de: ['Bitte warten Sie einen Moment', 'Gedrückt halten und sprechen', 'Keine Verbindung'],
  it: ['Attenda un momento, per favore', 'Tenga premuto e parli', 'Nessuna connessione'],
  pt: ['Aguarde um momento, por favor', 'Segure e fale', 'Sem conexão'],
  ru: ['Подождите немного, пожалуйста', 'Удерживайте и говорите', 'Нет соединения'],
  vi: ['Vui lòng đợi một chút', 'Giữ nút và nói', 'Không thể kết nối'],
  th: ['กรุณารอสักครู่', 'กดค้างไว้แล้วพูด', 'เชื่อมต่อไม่ได้'],
  id: ['Mohon tunggu sebentar', 'Tahan lalu bicara', 'Tidak dapat terhubung'],
  ar: ['يرجى الانتظار لحظة', 'اضغط مطولًا وتحدث', 'تعذّر الاتصال'],
  hi: ['कृपया थोड़ा इंतज़ार करें', 'दबाकर रखें और बोलें', 'कनेक्ट नहीं हो पा रहा है'],
  ms: ['Sila tunggu sebentar', 'Tekan lama dan bercakap', 'Tidak dapat menyambung'],
  fil: ['Sandali lang po', 'Pindutin nang matagal at magsalita', 'Hindi makakonekta'],
  tr: ['Lütfen biraz bekleyin', 'Basılı tutup konuşun', 'Bağlantı kurulamıyor'],
};

// Full guidance for the talk buttons. {me} is the reader's language, {other} the language of the other person.
// Other languages use the short strings above and SHORT_EXTRA without a second line,
// so the partner half never mixes in a language its reader does not know.
const DETAILS = {
  ko: {
    press: '눌러서 말하기', speakIn: '{me}로 말해 주세요', stop: '다 말했으면 한 번 더 눌러 주세요',
    other: '상대가 말하고 있어요', takeTurn: '누르면 내가 말할 수 있어요',
    connecting: '연결하고 있어요', wait: '잠시만 기다려 주세요',
    hold: '누르고 말하기', release: '누르는 동안만 들어요',
    micOff: '마이크 꺼짐', blocked: '마이크를 쓸 수 없어요. 잠시만 기다려 주세요.',
    noLink: '연결 안 됨', noLinkGuide: '지금은 연결할 수 없어요. 잠시만 기다려 주세요.', retry: '눌러서 다시 시도', allowMic: '마이크를 허용하면 말할 수 있어요',
    live: '듣고 있어요. 다 말하면 한 번 더 눌러 주세요', liveHold: '말해 주세요. 손을 떼면 통역해요', holdGuide: '버튼을 누른 채로 말해 주세요',
    own: '내가 한 말:', seenIn: '상대에게는 {other}로 보여요.', section: '내 화면',
  },
  ja: {
    press: '押して話す', speakIn: '{me}でどうぞ', stop: '話し終わったら、もう一度押してください',
    other: '相手が話しています', takeTurn: '押すと、あなたが話せます',
    connecting: '接続しています', wait: '少しお待ちください',
    hold: '押しながら話す', release: '離すと訳します',
    micOff: 'マイクオフ', blocked: 'マイクが使えません。少しお待ちください。',
    noLink: '接続できません', noLinkGuide: 'ただいま接続できません。少しお待ちください。', retry: '押すと、もう一度試します', allowMic: 'マイクを許可すると話せます',
    live: '話してください。終わったら、もう一度押してください', liveHold: '話してください。離すと訳します', holdGuide: 'ボタンを押しながら話してください',
    own: '自分の発言:', seenIn: '相手には{other}で表示されます。', section: 'あなたの画面',
  },
  en: {
    press: 'Tap to speak', speakIn: 'Speak in {me}', stop: 'Tap again when you finish',
    other: 'The other person is speaking', takeTurn: 'Tap to take your turn',
    connecting: 'Connecting', wait: 'Please wait a moment',
    hold: 'Hold to speak', release: 'Release to translate',
    micOff: 'Microphone off', blocked: 'The microphone is not available. Please wait a moment.',
    noLink: 'Not connected', noLinkGuide: 'We cannot connect right now. Please wait a moment.', retry: 'Tap to try again', allowMic: 'Allow the microphone to speak',
    live: 'Speak now. Tap again when you finish', liveHold: 'Speak now. Release to translate', holdGuide: 'Hold the button while you speak',
    own: 'You:', seenIn: 'They see this in {other}.', section: 'Your side',
  },
};

const RTL = new Set(['ar', 'fa', 'he', 'iw', 'ur', 'ps', 'sd', 'yi', 'ckb', 'dv']);

const baseOf = (code) => String(code || '').split('-')[0];

export function getReaderStrings(langCode) {
  const lang = STRINGS[langCode] ? langCode : STRINGS[baseOf(langCode)] ? baseOf(langCode) : 'en';
  const [talk, listening, empty, guide] = STRINGS[lang];
  return { lang, talk, listening, empty, guide };
}

/** Full guidance for one half. Missing lines are '' and must stay hidden. */
export function getHalfStrings(readerLang, otherLang) {
  const short = getReaderStrings(readerLang);
  const d = DETAILS[short.lang];
  if (!d) {
    const [wait, hold, noLink] = SHORT_EXTRA[short.lang];
    return {
      ...short, press: short.talk, speakIn: '', stop: '', other: wait, takeTurn: '',
      connecting: wait, wait, hold, release: '', micOff: wait, noLink, retry: '',
      blocked: wait, noLinkGuide: noLink, allowMic: short.guide,
      live: short.listening, liveHold: short.listening, holdGuide: hold,
      own: '', seenIn: '', section: languageName(readerLang, short.lang),
    };
  }
  const fill = (text) => withParticle(
    text.replace('{me}', languageName(readerLang, short.lang)).replace('{other}', languageName(otherLang, short.lang)),
  );
  return { ...short, ...d, speakIn: fill(d.speakIn), seenIn: fill(d.seenIn) };
}

/** Korean "로/으로" depends on the last syllable: 일본어로, 라틴으로. */
export function withParticle(text) {
  return text.replace(/([가-힣])로(?=[ 말보]|$)/g, (m, last) => {
    const final = (last.charCodeAt(0) - 0xac00) % 28;
    return final === 0 || final === 8 ? m : `${last}으로`;
  });
}

export function textDirection(langCode) {
  return RTL.has(baseOf(langCode)) ? 'rtl' : 'ltr';
}

const languageNames = new Map(); // a menu asks for about 2,000 names, and each formatter is slow to make

/** Language name for a reader: '일본어' for a Korean reader, '日本語' for a Japanese reader. */
export function languageName(langCode, readerLang = 'ko') {
  const code = langCode === 'iw' ? 'he' : langCode;
  try {
    if (!languageNames.has(readerLang)) {
      languageNames.set(readerLang, new Intl.DisplayNames([readerLang === 'iw' ? 'he' : readerLang], { type: 'language' }));
    }
    return languageNames.get(readerLang).of(code) || langCode;
  } catch {
    return langCode;
  }
}
