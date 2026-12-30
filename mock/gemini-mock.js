// Stand-in Gemini Live WebSocket server for tests and demo mode.
// Supports both `gemini-4-live-translate` (translationConfig) and
// `gemini-4-live` (systemInstruction), emits usageMetadata & goAway.

import { WebSocketServer } from 'ws';

const SAMPLE_LINES = [
  ['Where is the train station?', '기차역이 어디에 있나요?'],
  ['Could you recommend a good local restaurant?', '근처에 맛있는 현지 식당 추천해 주실 수 있나요?'],
  ['Please give me the receipt.', '영수증 부탁드립니다.'],
];

const CHUNKS_PER_WORD = 2;
const PAUSE_STEPS = 4;
const SILENT_AUDIO_24K = Buffer.alloc(24000 * 2 * 0.2).toString('base64');

export function validateSetup(message, { rejectSystemInstructionOnTranslate = false } = {}) {
  const setup = message?.setup;
  if (!setup) return 'first message must be setup';
  if (typeof setup.model !== 'string' || !setup.model.startsWith('models/')) return 'invalid model';
  const config = setup.generationConfig;
  if (!config?.responseModalities?.includes('AUDIO')) return 'responseModalities must be ["AUDIO"]';
  if (!setup.inputAudioTranscription || !setup.outputAudioTranscription) return 'transcriptions not enabled';

  const isTranslateModel = setup.model.includes('gemini-4-live-translate');
  if (isTranslateModel) {
    if (!config.translationConfig?.targetLanguageCode) {
      return 'missing generationConfig.translationConfig.targetLanguageCode';
    }
    if (rejectSystemInstructionOnTranslate && setup.systemInstruction) {
      return 'systemInstruction is not supported by gemini-4-live-translate';
    }
  } else {
    if (config.translationConfig) {
      return 'translationConfig is not supported on gemini-4-live';
    }
    if (!setup.systemInstruction || !Array.isArray(setup.systemInstruction.parts)) {
      return 'gemini-4-live requires systemInstruction.parts';
    }
  }
  return null;
}

export function validateAudio(audio) {
  if (audio.mimeType !== 'audio/pcm;rate=16000') return `unsupported mimeType ${audio.mimeType}`;
  const bytes = Buffer.from(audio.data ?? '', 'base64').length;
  if (!bytes || bytes % 2) return 'audio must be 16-bit PCM';
  return null;
}

export function attachMockGemini(
  server,
  { path = '/mock-live', goAwayAfterMs = 0, rejectSystemInstructionOnTranslate = false } = {},
) {
  const wss = new WebSocketServer({ noServer: true });
  const seenSetups = [];
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== path) return;
    wss.handleUpgrade(req, socket, head, (ws) =>
      runSession(ws, url.searchParams.get('access_token') ?? '', {
        goAwayAfterMs,
        rejectSystemInstructionOnTranslate,
        onSetup: (setup) => seenSetups.push(setup),
      }),
    );
  });
  wss.seenSetups = seenSetups;
  return wss;
}

function runSession(ws, token, { goAwayAfterMs, rejectSystemInstructionOnTranslate, onSetup }) {
  const send = (message) => ws.readyState === ws.OPEN && ws.send(Buffer.from(JSON.stringify(message)));
  if (!token.startsWith('mock-')) return ws.close(1008, 'invalid access token');

  let configured = false;
  let targetLang = 'ko';
  let line = 0;
  let heard = 0;
  let spoken = 0;
  let chunks = 0;
  let pause = 0;
  let promptTokens = 0;
  let responseTokens = 0;
  let goAwayTimer;

  const words = () => SAMPLE_LINES[line % SAMPLE_LINES.length].map((s) => s.split(' '));
  const finishLine = () => {
    const [source, target] = words();
    if (!heard) return;
    if (heard < source.length) {
      send({ serverContent: { inputTranscription: { text: ` ${source.slice(heard).join(' ')}`, languageCode: 'en' } } });
    }
    if (spoken < target.length) {
      send({ serverContent: { outputTranscription: { text: ` ${target.slice(spoken).join(' ')}`, languageCode: targetLang } } });
    }
    promptTokens += 25;
    responseTokens += 35;
    send({
      serverContent: { generationComplete: true, turnComplete: true },
      usageMetadata: {
        promptTokenCount: promptTokens,
        responseTokenCount: responseTokens,
        totalTokenCount: promptTokens + responseTokens,
      },
    });
    line++;
    heard = spoken = 0;
    pause = PAUSE_STEPS;
  };

  const step = () => {
    if (pause > 0) return void pause--;
    const [source, target] = words();
    if (heard < source.length) {
      const content = {
        inputTranscription: { text: `${heard ? ' ' : ''}${source[heard]}`, languageCode: 'en' },
      };
      if (heard + 1 < source.length) content.interimInputTranscription = { text: source[heard + 1] };
      send({ serverContent: content });
      heard++;
    }
    if (heard >= Math.min(2, source.length) && spoken < target.length) {
      send({
        serverContent: {
          outputTranscription: { text: `${spoken ? ' ' : ''}${target[spoken]}`, languageCode: targetLang },
          modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: SILENT_AUDIO_24K } }] },
        },
      });
      spoken++;
    }
    if (heard === source.length && spoken === target.length) finishLine();
  };

  ws.on('message', (raw) => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return ws.close(1007, 'invalid JSON');
    }

    if (!configured) {
      const error = validateSetup(message, { rejectSystemInstructionOnTranslate });
      if (error) return ws.close(1007, error);
      configured = true;
      targetLang = message.setup.generationConfig.translationConfig?.targetLanguageCode || 'ko';
      onSetup?.(message.setup);
      send({ setupComplete: {} });
      if (goAwayAfterMs > 0) {
        goAwayTimer = setTimeout(() => send({ goAway: { timeLeft: '10s' } }), goAwayAfterMs);
      }
      return;
    }

    if (message.clientContent?.turns?.length) {
      const txt = message.clientContent.turns[0]?.parts?.[0]?.text || 'Hello';
      send({
        serverContent: {
          outputTranscription: { text: `[mock-${targetLang}] ${txt}`, languageCode: targetLang },
          modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: SILENT_AUDIO_24K } }] },
          generationComplete: true,
          turnComplete: true,
        },
      });
      return;
    }

    const input = message.realtimeInput;
    if (!input) return ws.close(1007, 'unexpected message');
    if (input.audioStreamEnd) return finishLine();
    if (input.audio) {
      const error = validateAudio(input.audio);
      if (error) return ws.close(1007, error);
      if (++chunks % CHUNKS_PER_WORD === 0) step();
    }
  });

  ws.on('close', () => clearTimeout(goAwayTimer));
}
