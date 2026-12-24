import { useEffect, useId, useState } from 'react';
import { getEllieSpeechVoices, readEllieVoicePreference, saveEllieVoicePreference } from '@/lib/ellie-voice-preference';

export default function EllieVoiceSettings() {
  const labelId = useId();
  const [voices, setVoices] = useState(getEllieSpeechVoices);
  const [selectedVoice, setSelectedVoice] = useState(readEllieVoicePreference);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const synthesis = window.speechSynthesis;
    const refresh = () => setVoices(getEllieSpeechVoices());
    refresh();
    synthesis?.addEventListener?.('voiceschanged', refresh);
    return () => synthesis?.removeEventListener?.('voiceschanged', refresh);
  }, []);

  const savedVoiceAvailable = selectedVoice === '' || voices.some(voice => voice.voiceURI === selectedVoice);

  function changeVoice(voiceURI: string) {
    setNotice('');
    setError('');
    try {
      saveEllieVoicePreference(voiceURI);
      setSelectedVoice(voiceURI);
      setNotice('Voice preference saved on this browser.');
    } catch {
      setError('This browser could not save your voice preference.');
    }
  }

  return (
    <section className="panel" aria-labelledby={labelId}>
      <h2 id={labelId}>Conversation voice</h2>
      <p className="muted">Choose which browser voice Ellie uses when reading replies aloud. This only applies on this browser.</p>
      <label className="field-wrap">
        <span className="field-label">Voice for spoken replies</span>
        <select className="field" value={selectedVoice} onChange={event => changeVoice(event.target.value)} disabled={!voices.length}>
          <option value="">Browser default</option>
          {!savedVoiceAvailable && <option value={selectedVoice} disabled>Saved voice unavailable</option>}
          {voices.map(voice => <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name} ({voice.lang})</option>)}
        </select>
      </label>
      {!voices.length && <p className="muted">No selectable voices are available here. Ellie will use the browser default when speech is supported.</p>}
      {!!voices.length && !savedVoiceAvailable && <p className="muted">Your saved voice is unavailable. Ellie will use the browser default until that voice is available again.</p>}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
