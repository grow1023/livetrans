// Real-time Gemini Live cost tracker & $5 budget alert engine.
// Pricing: 25 audio tokens/sec -> Input $3.50 / 1M tokens ($0.00525 / min),
// Output $21.00 / 1M tokens ($0.0315 / min).

export const TOKENS_PER_SECOND = 25;
export const INPUT_PRICE_PER_1M = 3.5;
export const OUTPUT_PRICE_PER_1M = 21.0;
export const GPT_LIVE_AUDIO_USD_PER_MIN = 0.05;
export const GPT_LIVE_VIDEO_USD_PER_MIN = 0.07;
export const DEFAULT_BUDGET_LIMIT_USD = 5.0;
export const BUDGET_LIMIT_STORAGE_KEY = 'live-translator.budgetLimitUsd';

export function formatCostDurationBadge(totalUsd, elapsedSec) {
  const safeUsd = Number.isFinite(totalUsd) ? Math.max(0, totalUsd) : 0;
  const secs = Math.max(0, Math.floor(elapsedSec || 0));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  const timeStr = h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `$${safeUsd.toFixed(2)} · ${timeStr}`;
}

export function loadBudgetLimitUsd() {
  try {
    const raw = localStorage.getItem(BUDGET_LIMIT_STORAGE_KEY);
    if (!raw) return DEFAULT_BUDGET_LIMIT_USD;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_BUDGET_LIMIT_USD;
  } catch {
    return DEFAULT_BUDGET_LIMIT_USD;
  }
}

export function saveBudgetLimitUsd(limitUsd) {
  const clean = Number(limitUsd);
  if (!Number.isFinite(clean) || clean <= 0) return false;
  try {
    localStorage.setItem(BUDGET_LIMIT_STORAGE_KEY, String(clean));
    return true;
  } catch {
    return false;
  }
}

export class CostTracker extends EventTarget {
  constructor({ limitUsd = loadBudgetLimitUsd(), nowFn = () => Date.now() } = {}) {
    super();
    this.limitUsd = limitUsd;
    this.nowFn = nowFn;
    this.startedAt = 0;
    this.stoppedAt = 0;
    this.alertFired = false;
    this.flatUsd = 0;
    /** @type {Map<number|string, { reportedIn: number, reportedOut: number, audioInMs: number, audioOutBytes: number }>} */
    this.connections = new Map();
  }

  _bucket(connId = 'default') {
    let b = this.connections.get(connId);
    if (!b) {
      b = { reportedIn: 0, reportedOut: 0, audioInMs: 0, audioOutBytes: 0 };
      this.connections.set(connId, b);
    }
    return b;
  }

  startSession() {
    if (!this.startedAt) this.startedAt = this.nowFn();
    this.stoppedAt = 0;
  }

  stopSession() {
    if (this.startedAt && !this.stoppedAt) {
      this.stoppedAt = this.nowFn();
    }
  }

  setLimitUsd(limitUsd) {
    const n = Number(limitUsd);
    if (!Number.isFinite(n) || n <= 0) return;
    this.limitUsd = n;
    saveBudgetLimitUsd(n);
    if (this.getSummary().totalUsd < this.limitUsd) {
      this.alertFired = false;
    } else {
      this._checkBudget();
    }
  }

  recordInputAudio(ms, connId = 'default') {
    if (!ms || ms <= 0) return;
    const b = this._bucket(connId);
    b.audioInMs += ms;
    this._emitUpdate();
  }

  recordOutputAudioBytes(byteLength, connId = 'default') {
    if (!byteLength || byteLength <= 0) return;
    const b = this._bucket(connId);
    b.audioOutBytes += byteLength;
    this._emitUpdate();
  }

  recordUsageMetadata(usageMetadata, connId = 'default') {
    if (!usageMetadata || typeof usageMetadata !== 'object') return;
    const b = this._bucket(connId);
    const inTokens = Number(usageMetadata.promptTokenCount ?? usageMetadata.inputTokenCount ?? 0);
    const outTokens = Number(
      usageMetadata.responseTokenCount ?? usageMetadata.candidatesTokenCount ?? usageMetadata.outputTokenCount ?? 0,
    );
    if (Number.isFinite(inTokens) && inTokens > 0) {
      b.reportedIn = Math.max(b.reportedIn, inTokens);
    }
    if (Number.isFinite(outTokens) && outTokens > 0) {
      b.reportedOut = Math.max(b.reportedOut, outTokens);
    }
    this._emitUpdate();
  }

  recordFlatDurationCost(ms, usdPerMin = GPT_LIVE_AUDIO_USD_PER_MIN) {
    const dur = Number(ms);
    const rate = Number(usdPerMin);
    if (!Number.isFinite(dur) || dur <= 0 || !Number.isFinite(rate) || rate < 0) return;
    this.flatUsd += (dur / 60_000) * rate;
    this._emitUpdate();
  }

  /** A request with a known price. */
  recordUsd(usd) {
    if (!(usd > 0)) return;
    this.flatUsd += usd;
    this._emitUpdate();
  }

  reset() {
    this.connections.clear();
    this.startedAt = 0;
    this.stoppedAt = 0;
    this.alertFired = false;
    this.flatUsd = 0;
    this._emitUpdate();
  }

  getElapsedSeconds() {
    if (!this.startedAt) return 0;
    const end = this.stoppedAt || this.nowFn();
    return Math.max(0, Math.floor((end - this.startedAt) / 1000));
  }

  getSummary() {
    let inputTokens = 0;
    let outputTokens = 0;
    let totalAudioInMs = 0;
    let totalAudioOutBytes = 0;

    for (const b of this.connections.values()) {
      totalAudioInMs += b.audioInMs;
      totalAudioOutBytes += b.audioOutBytes;
      const estInTokens = (b.audioInMs / 1000) * TOKENS_PER_SECOND;
      const outSec = b.audioOutBytes / (24000 * 2);
      const estOutTokens = outSec * TOKENS_PER_SECOND;

      // The larger one counts. It is not known if a report covers one turn or the whole connection,
      // so a report for one short turn must not replace the estimate of a long talk.
      inputTokens += Math.max(b.reportedIn, estInTokens);
      outputTokens += Math.max(b.reportedOut, estOutTokens);
    }

    const inputUsd = (inputTokens / 1_000_000) * INPUT_PRICE_PER_1M;
    const outputUsd = (outputTokens / 1_000_000) * OUTPUT_PRICE_PER_1M;
    const totalUsd = inputUsd + outputUsd + this.flatUsd;
    const elapsedSec = this.getElapsedSeconds();

    return {
      totalUsd,
      inputUsd,
      outputUsd,
      inputTokens: Math.round(inputTokens),
      outputTokens: Math.round(outputTokens),
      inputMinutes: totalAudioInMs / 60_000,
      outputMinutes: totalAudioOutBytes / (24000 * 2 * 60),
      elapsedSec,
      limitUsd: this.limitUsd,
      limitExceeded: totalUsd >= this.limitUsd,
      badgeText: formatCostDurationBadge(totalUsd, elapsedSec),
    };
  }

  _checkBudget() {
    const summary = this.getSummary();
    if (!this.alertFired && summary.totalUsd >= this.limitUsd) {
      this.alertFired = true;
      this.dispatchEvent(new CustomEvent('budget-alert', { detail: summary }));
    }
  }

  _emitUpdate() {
    const summary = this.getSummary();
    this.dispatchEvent(new CustomEvent('change', { detail: summary }));
    this._checkBudget();
  }
}
