import { resolveVoice, toSimulLanguageCode } from '../languages.js';
import {
  LIVE_MODEL,
  TRANSLATE_MODEL,
  buildConversationInstruction,
  buildOneWayInstruction,
  buildSourceLockInstruction,
  swapGlossary,
} from './protocol.js';

export { LIVE_MODEL, TRANSLATE_MODEL };

/**
 * Determine model + setup schema capabilities for the current configuration snapshot.
 *
 * `gemini-4-live-translate` natively supports `translationConfig` and low-latency
 * one-way translation, but may restrict or reject `systemInstruction` depending on
 * endpoint constraints. When a custom glossary is enabled in Simul mode, this router
 * supports either:
 *   - `'translate-first'`: try `gemini-4-live-translate` with glossary `systemInstruction`,
 *     and auto-fallback to `gemini-4-live` if the endpoint rejects with close code `1007`.
 *   - `'live-fallback'`: route directly to `gemini-4-live` whenever glossary is active.
 *
 * `snapshot.translateModel` and `snapshot.liveModel` are the names from the settings of the server.
 */
export function resolveRoute(snapshot = {}) {
  const mode = snapshot.mode === 'conversation' ? 'conversation' : 'simul';
  const glossary = Array.isArray(snapshot.glossary) ? snapshot.glossary : [];
  const glossaryActive = snapshot.glossaryEnabled !== false && glossary.length > 0;
  const routingMode = snapshot.glossaryRoutingMode === 'live-fallback' ? 'live-fallback' : 'translate-first';

  const lockSourceLang = snapshot.lockSourceLang === true;
  const translateModel = snapshot.translateModel || TRANSLATE_MODEL;
  const liveModel = snapshot.liveModel || LIVE_MODEL;

  if (mode === 'conversation') {
    return {
      model: liveModel,
      useTranslationConfig: false,
      useSystemInstruction: true,
      glossaryActive,
      reason: 'conversation-bidi',
      fallbackModel: null,
    };
  }

  if (!glossaryActive && !lockSourceLang) {
    return {
      model: translateModel,
      useTranslationConfig: true,
      useSystemInstruction: false,
      glossaryActive: false,
      reason: 'simul-no-glossary',
      fallbackModel: null,
    };
  }

  if (routingMode === 'live-fallback' || snapshot.forceFallback === true) {
    return {
      model: liveModel,
      useTranslationConfig: false,
      useSystemInstruction: true,
      glossaryActive,
      reason: glossaryActive ? 'glossary-live-fallback' : 'source-lock-live-fallback',
      fallbackModel: null,
    };
  }

  return {
    model: translateModel,
    useTranslationConfig: true,
    useSystemInstruction: true,
    glossaryActive,
    reason: glossaryActive ? 'glossary-translate-first' : 'source-lock-translate',
    fallbackModel: liveModel,
  };
}

export function buildGlossaryOnlyInstruction(glossary = []) {
  if (!glossary.length) return '';
  const lines = glossary.map((e) => `- ${e.source} -> ${e.target}`).join('\n');
  return (
    'Use the following glossary for specific terms. Match each term case-insensitively ' +
    'and always render it as its paired translation:\n' +
    lines
  );
}

/**
 * Build the complete `{ setup }` message according to `resolveRoute(snapshot)`.
 */
export function buildSetupPayload(snapshot = {}) {
  const route = resolveRoute(snapshot);
  const mode = snapshot.mode === 'conversation' ? 'conversation' : 'simul';
  const targetLang = snapshot.targetLang || 'ko';
  const sourceLang = snapshot.sourceLang || 'en';
  const voice = resolveVoice(snapshot.voice);
  const echoTargetLanguage = Boolean(snapshot.echoTargetLanguage);
  const terms = route.glossaryActive ? snapshot.glossary || [] : [];
  // "Listen" of the simultaneous mode names my language twice: the terms then come in the partner's language.
  const listens = mode === 'simul' && toSimulLanguageCode(sourceLang) === toSimulLanguageCode(targetLang);
  const glossary = listens ? swapGlossary(terms) : terms;

  const generationConfig = {
    responseModalities: ['AUDIO'],
  };

  if (!route.useTranslationConfig) {
    generationConfig.temperature = 0.1;
  }

  if (voice) {
    generationConfig.speechConfig = {
      voiceConfig: {
        prebuiltVoiceConfig: { voiceName: voice },
      },
    };
  }

  if (route.useTranslationConfig) {
    generationConfig.translationConfig = {
      targetLanguageCode: toSimulLanguageCode(targetLang),
      echoTargetLanguage,
    };
  }

  const setup = {
    model: `models/${route.model}`,
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    generationConfig,
  };

  if (route.useSystemInstruction) {
    let text;
    const tone = snapshot.tone || 'polite';
    if (mode === 'conversation') {
      text = buildConversationInstruction(sourceLang, targetLang, glossary, tone);
    } else if (route.useTranslationConfig) {
      text = snapshot.lockSourceLang
        ? buildSourceLockInstruction(sourceLang, targetLang, glossary, tone)
        : buildGlossaryOnlyInstruction(glossary);
    } else {
      text = buildOneWayInstruction(targetLang, glossary, sourceLang, tone);
    }
    if (text) {
      setup.systemInstruction = { parts: [{ text }] };
    }
  }

  return { setup, route };
}
