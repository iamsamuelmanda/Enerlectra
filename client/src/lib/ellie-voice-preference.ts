const STORAGE_KEY = 'enerlectra.ellie.voice';

export function readEllieVoicePreference(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveEllieVoicePreference(voiceURI: string): void {
  if (!voiceURI) window.localStorage.removeItem(STORAGE_KEY);
  else window.localStorage.setItem(STORAGE_KEY, voiceURI);
}

export function getEllieSpeechVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined') return [];
  const voices = window.speechSynthesis?.getVoices?.() ?? [];
  return [...new Map(voices.map(voice => [voice.voiceURI, voice])).values()];
}
