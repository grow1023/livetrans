// The sheet where a user puts an own API key. One key is enough: the app then uses what that service can do.
import { getSavedApiKey, getSavedOpenAiKey, setSavedApiKey, setSavedOpenAiKey } from './engine/auth.js';

const SERVICES = {
  openai: {
    ids: ['#openaiApiKeyInput', '#openaiApiKeyStatus', '#clearOpenAiKeyBtn'], get: getSavedOpenAiKey, set: setSavedOpenAiKey,
    url: 'https://api.openai.com/v1/models/', headers: (key) => ({ Authorization: `Bearer ${key}` }),
    refused: [401], // 403 is a key with limited rights, which can still be allowed to interpret
  },
  gemini: {
    ids: ['#apiKeyInput', '#apiKeyStatus', '#clearApiKeyBtn'], get: getSavedApiKey, set: setSavedApiKey,
    url: 'https://generativelanguage.googleapis.com/v1beta/models/', headers: (key) => ({ 'x-goog-api-key': key }),
    refused: [400, 401, 403],
  },
};

/**
 * Asks the service itself about a model, which costs nothing.
 * @returns {Promise<'ok' | 'bad' | 'no-model' | 'unknown'>} 'unknown': no signal, or the key may not be asked about
 */
export async function checkKey(name, key, model, fetchImpl = (...a) => fetch(...a)) {
  const { url, headers, refused } = SERVICES[name];
  if (!/^[\x21-\x7e]+$/.test(key)) return 'bad'; // a header cannot carry it, for example a copied sentence
  try {
    const { ok, status } = await fetchImpl(url + encodeURIComponent(model), { headers: headers(key), signal: AbortSignal.timeout(8000) });
    if (ok) return 'ok';
    return status === 404 ? 'no-model' : refused.includes(status) ? 'bad' : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * @param strings () => the texts of the interface language
 * @param getServer () => {openai, gemini: {model, hasKey}} the model names and whether the server has a key
 * @param onChange () => void after a key was saved or removed
 */
export function createKeySheet({ sheet, strings, getServer, onChange }) {
  const $ = (selector) => sheet.querySelector(selector);
  const fields = Object.entries(SERVICES).map(([name, { ids, get, set }]) => ({ name, input: $(ids[0]), status: $(ids[1]), clear: $(ids[2]), get, set }));
  const [form, submit, error] = ['#keyForm', '#keySubmit', '#keyError'].map($);
  let then = null;
  let wanted = {}; // {name, isNeeded, wasRefused}
  let visit = 0; // an answer for a sheet that was closed must not start anything

  const refresh = () => {
    for (const { name, status, get, clear } of fields) {
      const key = get();
      status.textContent = key ? strings().keySaved.replace('{tail}', key.slice(-4)) : getServer()[name].hasKey ? strings().keyServer : strings().keyNone;
      status.classList.remove('is-bad');
      clear.hidden = !key;
    }
  };

  const tell = ({ status }, text) => {
    status.textContent = text;
    status.classList.add('is-bad');
  };

  for (const field of fields) {
    field.clear.addEventListener('click', () => {
      field.set('');
      field.input.value = '';
      refresh();
      field.input.focus();
      onChange();
    });
  }

  sheet.addEventListener('close', () => { visit += 1; });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    refresh();
    error.textContent = '';
    const mine = visit;
    const typed = fields.map((field) => ({ field, key: field.input.value.trim() }))
      .filter(({ field, key }) => key && (key !== field.get() || (wanted.wasRefused && field.name === wanted.name)));
    submit.disabled = true;
    submit.textContent = strings().keysChecking;
    const answers = await Promise.all(typed.map(({ field, key }) => checkKey(field.name, key, getServer()[field.name].model)));
    submit.disabled = false;
    submit.textContent = strings().keysSubmit;
    if (mine !== visit) return;
    let isStored = true;
    typed.forEach(({ field, key }, i) => { if (answers[i] !== 'bad') isStored = field.set(key) && isStored; });
    refresh();
    onChange(); // before the findings, because the app writes the state of the keys again
    typed.forEach(({ field }, i) => {
      if (answers[i] === 'bad') tell(field, strings().keyBad);
      if (answers[i] === 'no-model') tell(field, strings().keyNoModel(getServer()[field.name].model));
    });
    if (!isStored) error.textContent = strings().keyNotStored;
    else if (!fields.some(({ name, get }) => get() || getServer()[name].hasKey)) error.textContent = answers.includes('bad') ? '' : strings().keysEmpty;
    const lacking = wanted.isNeeded ? fields.find(({ name, get }) => name === wanted.name && !get() && !getServer()[name].hasKey) : null;
    const wrong = typed[answers.findIndex((a) => a === 'bad' || a === 'no-model')]?.field || lacking;
    if (lacking && lacking === wrong && !typed.some(({ field }) => field === lacking)) tell(lacking, strings().keyNeededHere);
    wrong?.input.focus(); // also brings the finding into view
    if (error.textContent || wrong || !fields.some(({ name, get }) => get() || getServer()[name].hasKey)) return;
    const go = then;
    sheet.close();
    go?.();
  });

  return {
    refresh,
    /**
     * `next` runs when a key is there. `name` is the service that is missing.
     * `isNeeded`: the key of the other service does not help. `wasRefused`: check the stored key again.
     */
    open(next = null, name = 'openai', { isNeeded = false, wasRefused = false } = {}) {
      then = next;
      wanted = { name, isNeeded, wasRefused };
      error.textContent = '';
      refresh();
      for (const { input, get } of fields) input.value = get();
      if (!sheet.open) sheet.showModal();
      fields.find((field) => field.name === name).input.focus();
    },
  };
}
