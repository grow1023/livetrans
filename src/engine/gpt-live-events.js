/**
 * Pure parser mapping OpenAI `oai-events` DataChannel JSON messages to internal
 * `LiveSession`-compatible events.
 */
export function parseGptLiveEvent(ev) {
  if (!ev || typeof ev !== 'object') return null;
  const type = String(ev.type || '');

  if (type === 'session.started' || type === 'session.created') {
    return { kind: 'session-started', session: ev.session || null };
  }
  if (type === 'session.input_transcript.delta') {
    return ev.delta
      ? { kind: 'transcript', stream: 'input', text: String(ev.delta), finished: false }
      : null;
  }
  if (type === 'session.input_transcript.done') {
    return { kind: 'transcript', stream: 'input', text: String(ev.text || ev.transcript || ''), finished: true, boundary: !ev.text && !ev.transcript };
  }
  if (type === 'session.output_transcript.delta') {
    return ev.delta
      ? { kind: 'transcript', stream: 'output', text: String(ev.delta), finished: false }
      : null;
  }
  if (type === 'session.output_transcript.done') {
    return { kind: 'transcript', stream: 'output', text: String(ev.text || ev.transcript || ''), finished: true, boundary: !ev.text && !ev.transcript };
  }

  // Fallback compatibility for Realtime API schema events
  if (type === 'conversation.item.input_audio_transcription.delta') {
    return ev.delta
      ? { kind: 'transcript', stream: 'input', text: String(ev.delta), finished: false }
      : null;
  }
  if (type === 'conversation.item.input_audio_transcription.completed') {
    return { kind: 'transcript', stream: 'input', text: String(ev.transcript || ''), finished: true, boundary: !ev.transcript };
  }
  if (type === 'response.output_audio_transcript.delta' || type === 'response.audio_transcript.delta') {
    return ev.delta
      ? { kind: 'transcript', stream: 'output', text: String(ev.delta), finished: false }
      : null;
  }
  if (type === 'response.output_audio_transcript.done' || type === 'response.audio_transcript.done') {
    return { kind: 'transcript', stream: 'output', text: String(ev.transcript || ''), finished: true, boundary: !ev.transcript };
  }
  if (type === 'response.done') {
    return { kind: 'turn' };
  }
  if (type === 'session.interrupted' || type === 'input_audio_buffer.speech_started') {
    return { kind: 'interrupted' };
  }
  if (type === 'session.usage.updated') {
    return { kind: 'usage', usage: ev.usage || null };
  }
  if (type === 'session.delegation.created') {
    return { kind: 'delegation' };
  }
  // Work of the delegated model arrives inside an envelope.
  if (type === 'response.event') {
    const inner = ev.event || {};
    if (inner.type === 'response.output_item.done' && inner.item?.type === 'function_call') {
      return { kind: 'tool-call', callId: inner.item.call_id, name: inner.item.name, args: String(inner.item.arguments || '{}') };
    }
    if (inner.type === 'response.output_item.added' && inner.item?.type === 'web_search_call') return { kind: 'web-search' };
    if (inner.type === 'response.completed') return { kind: 'backend-done', usage: inner.response?.usage || null };
    return null;
  }
  if (type === 'session.closed') {
    return { kind: 'closed', reason: ev.reason || '' };
  }
  if (type === 'error') {
    return { kind: 'error', message: ev.error?.message || ev.message || 'OpenAI Live error' };
  }
  return null;
}
