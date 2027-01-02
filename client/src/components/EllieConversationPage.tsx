import { ellieLinks } from '@/lib/ellie-links';
import EllieMarketReview from '@/components/EllieMarketReview';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { BookOpen, ChevronDown, ListChecks, Mic, Plus, Send, Volume2 } from 'lucide-react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { apiGet, apiPost, apiPostAudio } from '@/lib/api';
import EvidenceIntake from '@/components/EvidenceIntake';
import EllieFlowmark from '@/components/EllieFlowmark';
import EllieActivitySignal from '@/components/EllieActivitySignal';
import EllieSourceLinks, { type EllieSource } from '@/components/EllieSourceLinks';
import EllieNativeActionReview from '@/components/EllieNativeActionReview';
import EllieMessageContext from '@/components/EllieMessageContext';
import { readEllieVoicePreference } from '@/lib/ellie-voice-preference';
import { ellieMessageDisplayText } from '@/lib/ellie-message-display';
import { smartPromptsForModel, type SituationalSignal } from '@/lib/home-role-brief';
import './ellie-dispatch.css';

type EllieAwarenessResponse = {
  organizationId: string;
  counts?: {
    enabledCapabilityCount?: number;
  };
  situational?: {
    operatingModelKeys?: string[];
    operatingModelLabels?: string[];
    enabledCapabilityCount?: number;
    signals?: SituationalSignal[];
  };
};

type EllieResult = { inference: { summary: string; rationale: string; recommendationType: string; confidence: number; evidenceUsed: string[]; targetSituationId?: string }; memoryCount: number; note?: string; conversationId?: string };
type EllieConversation = { id: string; title: string; status: string; last_message_at: string | null };
type EllieConversationList = { conversations: EllieConversation[] };
type EllieMessage = { id: string; role: 'USER' | 'ASSISTANT' | 'SYSTEM'; content: string; sources?: EllieSource[]; sourcesUnavailable?: boolean; metadata?: { deliveryStatus?: 'PENDING' | 'COMPLETED' | 'FAILED'; [key: string]: unknown }; created_at: string };
/** Recover proposal references from the immutable ledger. Chat metadata alone is
 * never evidence that a request exists, so every id is re-checked server-side. */
function nativeActionIds(item: EllieMessage): string[] {
  if (item.role !== 'USER' || !Array.isArray(item.metadata?.nativeActionIds)) return [];
  return [...new Set(item.metadata.nativeActionIds.filter((id): id is string => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)))].slice(0, 8);
}
/** The tools Ellie read for this answer, so the person can carry on in them. */
function toolsToOpen(item: EllieMessage): Array<{ label: string; to: string }> {
  if (item.role !== 'ASSISTANT' || !Array.isArray(item.metadata?.openTools)) return [];
  return ellieLinks(item.metadata.openTools);
}
export default function EllieConversationPage({ canSend, organizationId, canApprove, canReadSituations, canReadMessageLinks }: {
  canSend: boolean; organizationId: string; canApprove: boolean; canReadSituations: boolean; canReadMessageLinks?: boolean;
}) {
  const [listening, setListening] = useState(false);
  const [working, setWorking] = useState(false);
  const [checking, setChecking] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [speechVoices, setSpeechVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [selectedVoice] = useState(readEllieVoicePreference);
  const [conversationId, setConversationId] = useState('');
  const [conversationMessages, setConversationMessages] = useState<EllieMessage[]>([]);
  const [conversations, setConversations] = useState<EllieConversation[]>([]);
  const restoreStarted = useRef(false);
  const activeConversationRef = useRef('');
  const restoreEpoch = useRef(0);
  const [conversationLoading, setConversationLoading] = useState(false);
  // A question carried here in a link waits in the box; the person still sends it. Only a tap on Home's own line asks it
  // straight away: that mark travels inside the app, so no outside link can speak for them.
  const arrival = useLocation().state as { ask?: unknown } | null;
  const askOnArrival = useRef(typeof arrival?.ask === 'string' ? arrival.ask : '');
  const [restored, setRestored] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const [message, setMessage] = useState(() => (searchParams.get('prompt') ?? '').slice(0, 2000));
  useEffect(() => {
    if (!searchParams.has('prompt')) return;
    const rest = new URLSearchParams(searchParams); rest.delete('prompt');
    setSearchParams(rest, { replace: true });
  }, [searchParams, setSearchParams]);
  const [pendingQuestion, setPendingQuestion] = useState('');
  const pendingArticle = useRef<HTMLElement>(null);
  useEffect(() => {
    if (pendingQuestion) pendingArticle.current?.scrollIntoView({ block: 'nearest' });
  }, [pendingQuestion]);
  // A chat opens at its latest question, and a new answer comes into view with the question above it. Only the chat
  // itself moves, never the page, and nothing moves while the reader is looking back through the same messages.
  const latestQuestion = useRef<HTMLElement>(null);
  const lastMessageId = conversationMessages.at(-1)?.id;
  const lastQuestionId = conversationMessages.filter(item => item.role === 'USER').at(-1)?.id;
  useEffect(() => {
    const question = latestQuestion.current, chat = question?.closest('.ellie-dialog-body');
    if (lastMessageId && question && chat) chat.scrollTop += question.getBoundingClientRect().top - chat.getBoundingClientRect().top - 8;
  }, [lastMessageId]);
  const [error, setError] = useState('');
  // Ordinary conversation never writes a shared record. A request is created
  // only when the reader explicitly asks for one, and the server rechecks
  // authority immediately before the proposal can be saved.
  const [canProposeNative, setCanProposeNative] = useState(false);
  const [proposalBusy, setProposalBusy] = useState<string | null>(null);
  const [proposalNotice, setProposalNotice] = useState<{ messageId: string; text: string } | null>(null);
  const [awareness, setAwareness] = useState<EllieAwarenessResponse | null>(null);
  const mediaRecorder = useRef<MediaRecorder | null>(null);
  const audioChunks = useRef<Blob[]>([]);
  const unmounted = useRef(false);
  const voiceSessionActive = useRef(false);

  const loadAwareness = useCallback(async () => {
    try {
      const result = await apiGet<EllieAwarenessResponse>('/intelligence/ellie/brief');
      if (!unmounted.current) setAwareness(result);
    } catch {
      // Keep Ellie usable silently if background context fetch fails.
    }
  }, []);

  useEffect(() => {
    void loadAwareness();
    const refreshQuietly = () => {
      if (document.visibilityState === 'visible') void loadAwareness();
    };
    document.addEventListener('visibilitychange', refreshQuietly);
    window.addEventListener('focus', refreshQuietly);
    return () => {
      document.removeEventListener('visibilitychange', refreshQuietly);
      window.removeEventListener('focus', refreshQuietly);
    };
  }, [organizationId, loadAwareness]);
  useEffect(() => {
    unmounted.current = false;
    const loadVoices = () => setSpeechVoices(window.speechSynthesis?.getVoices?.() || []);
    loadVoices();
    window.speechSynthesis?.addEventListener?.('voiceschanged', loadVoices);
    return () => {
      unmounted.current = true;
      window.speechSynthesis?.removeEventListener?.('voiceschanged', loadVoices);
      voiceSessionActive.current = false;
      const recorder = mediaRecorder.current;
      if (recorder && recorder.state !== 'inactive') recorder.stop();
      mediaRecorder.current?.stream.getTracks().forEach(track => track.stop());
      mediaRecorder.current = null;
      window.speechSynthesis?.cancel();
    };
  }, []);

  useEffect(() => {
    if (restoreStarted.current) return;
    restoreStarted.current = true;
    let cancelled = false;
    const restoreToken = ++restoreEpoch.current;
    const restoreConversation = async () => {
      setConversationLoading(true);
      try {
        const result = await apiGet<EllieConversationList>('/intelligence/ellie/conversations');
        if (cancelled || restoreEpoch.current !== restoreToken) return;
        setConversations(result.conversations || []);
        const latest = result.conversations?.[0];
        if (!latest) { setConversationId(''); activeConversationRef.current = ''; setConversationMessages([]); setRestored(true); return; }
        activeConversationRef.current = latest.id;
        setConversationId(latest.id);
        const history = await apiGet<{ messages: EllieMessage[]; canProposeNative?: boolean }>('/intelligence/ellie/conversations/' + latest.id + '/messages?recordLinks=1');
        if (!cancelled && restoreEpoch.current === restoreToken && activeConversationRef.current === latest.id) { setCanProposeNative(history.canProposeNative === true); setConversationMessages(history.messages || []); setRestored(true); }
      } catch (cause) {
        if (!cancelled && restoreEpoch.current === restoreToken) {
          setError(cause instanceof Error ? cause.message : 'Could not restore your previous Ellie conversation.');
          restoreStarted.current = false;
        }
      } finally { if (!cancelled && restoreEpoch.current === restoreToken) setConversationLoading(false); }
    };
    void restoreConversation();
    return () => { cancelled = true; restoreEpoch.current += 1; restoreStarted.current = false; };
  }, []);

  const loadConversation = async (id: string) => {
    if (!id || working) return;
    restoreEpoch.current += 1;
    setConversationLoading(true); setError('');
    activeConversationRef.current = id; setConversationId(id);
    try {
      const history = await apiGet<{ messages: EllieMessage[]; canProposeNative?: boolean }>('/intelligence/ellie/conversations/' + id + '/messages?recordLinks=1');
      if (activeConversationRef.current === id) { setCanProposeNative(history.canProposeNative === true); setConversationMessages(history.messages || []); }
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not open that conversation.'); }
    finally { setConversationLoading(false); }
  };
  const startNewConversation = async () => {
    if (!canSend || working) return;
    setError(''); setConversationMessages([]); setConversationId(''); activeConversationRef.current = '';
    restoreEpoch.current += 1;
    setConversationLoading(false);
    restoreStarted.current = true;
  };
  const sendToEllie = async (value: string, retryMessageId?: string) => {
    if (!canSend || !value.trim() || working) return;
    restoreStarted.current = true;
    restoreEpoch.current += 1;
    setConversationLoading(false);
    setWorking(true); setError('');
    // A retry already has a message in the thread. Never render it twice.
    if (!retryMessageId) {
      setPendingQuestion(value.trim());
    }
    let accepted = false;
    let activeId = activeConversationRef.current || conversationId;
    try {
      if (!activeId) {
        const created = await apiPost<{ conversation: EllieConversation }>('/intelligence/ellie/conversations', { title: value.trim().slice(0, 80) || 'New conversation' });
        if (unmounted.current) return;
        activeId = created.conversation.id; activeConversationRef.current = activeId; setConversationId(activeId);
        setConversations(previous => [created.conversation, ...previous.filter(item => item.id !== activeId)]);
      }
      if (unmounted.current) return;
      setChecking(true);
      try {
        await apiPost<EllieResult>('/intelligence/ellie', { message: value.trim(), conversationId: activeId, recordLinks: true, ...(retryMessageId ? { retryMessageId } : {}) });
        accepted = true;
      } finally {
        if (!unmounted.current) setChecking(false);
      }
      if (unmounted.current) return;
      const history = await apiGet<{ messages: EllieMessage[]; canProposeNative?: boolean }>('/intelligence/ellie/conversations/' + activeId + '/messages?recordLinks=1');
      if (activeConversationRef.current === activeId) { setCanProposeNative(history.canProposeNative === true); setConversationMessages(history.messages || []); }
      setConversations(previous => previous.map(item => item.id === activeId ? { ...item, last_message_at: new Date().toISOString() } : item).sort((a,b) => (b.last_message_at || '').localeCompare(a.last_message_at || '')));
    } catch (e) {
      if (unmounted.current) return;
      const reason = e instanceof Error ? e.message : 'Ellie could not complete that request.';
      setError(/^Request failed with status 5/.test(reason) ? 'The connection to Ellie was interrupted. Check for a reply before sending again.' : reason);
      let saved = accepted || Boolean(retryMessageId);
      if (activeId) {
        try {
          const history = await apiGet<{ messages: EllieMessage[]; canProposeNative?: boolean }>('/intelligence/ellie/conversations/' + activeId + '/messages?recordLinks=1');
          if (unmounted.current || activeConversationRef.current !== activeId) return;
          const messages = history.messages || [];
          const stored = messages.find(item => item.role === 'USER' && (retryMessageId ? item.id === retryMessageId :
            item.content === value.trim() && !conversationMessages.some(previous => previous.id === item.id)));
          saved ||= Boolean(stored);
          if (stored?.metadata?.deliveryStatus === 'PENDING' || stored?.metadata?.deliveryStatus === 'COMPLETED') setError('');
          setCanProposeNative(history.canProposeNative === true);
          setConversationMessages(messages);
        } catch { /* Preserve the original error. */ }
      }
      // Keep a follow-up the user has already started. Never auto-resend.
      if (!saved && !unmounted.current) setMessage(draft => draft || value);
    } finally {
      if (!unmounted.current) { setPendingQuestion(''); setWorking(false); }
    }
  };
  const requestEllieProposal = async (messageId: string) => {
    const activeId = activeConversationRef.current || conversationId;
    if (!activeId || !messageId || working || proposalBusy || !canProposeNative) return;
    restoreStarted.current = true;
    setProposalBusy(messageId); setProposalNotice(null);
    let confirmedByResponse = false;
    let requestFailed = false;
    try {
      const result = await apiPost<{ nativeActionProposals?: Array<{ actionId: string }> }>('/intelligence/ellie/proposals', { conversationId: activeId, messageId });
      confirmedByResponse = !!result.nativeActionProposals?.length;
    } catch {
      requestFailed = true;
    }
    try {
      if (unmounted.current || activeConversationRef.current !== activeId) return;
      // The proposal tool may have saved a request even if the model's last
      // response failed. Only the reloaded message's ledger references can
      // resolve that ambiguity; empty model output alone cannot.
      const history = await apiGet<{ messages: EllieMessage[]; canProposeNative?: boolean }>('/intelligence/ellie/conversations/' + activeId + '/messages?recordLinks=1');
      if (unmounted.current || activeConversationRef.current !== activeId) return;
      setCanProposeNative(history.canProposeNative === true);
      const messages = history.messages || [];
      setConversationMessages(messages);
      const source = messages.find(item => item.id === messageId);
      if (source && nativeActionIds(source).length) return;
      const text = requestFailed || confirmedByResponse || !source
        ? 'I couldn’t confirm whether a request was saved. Check this conversation before retrying.'
        : 'Ellie did not propose a request for that message.';
      setProposalNotice({ messageId, text });
    } catch {
      if (!unmounted.current && activeConversationRef.current === activeId) {
        setProposalNotice({ messageId, text: 'I couldn’t check saved requests. Reopen this conversation before retrying.' });
      }
    } finally { if (!unmounted.current) setProposalBusy(null); }
  };
  const speakText = (text: string) => {
    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
      setError('Spoken responses are not supported by this browser. You can still read the response.');
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = navigator.language || 'en-ZM';
    const voice = speechVoices.find(item => item.voiceURI === selectedVoice);
    if (voice) utterance.voice = voice;
    utterance.rate = 0.96;
    utterance.onstart = () => setSpeaking(true);
    utterance.onend = () => setSpeaking(false);
    utterance.onerror = () => { setSpeaking(false); setError('Ellie could not play the spoken response.'); };
    window.speechSynthesis.speak(utterance);
  };
  const stopListening = () => {
    voiceSessionActive.current = false;
    setListening(false);
    const recorder = mediaRecorder.current;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  };
  const talk = async () => {
    if (!canSend) return;
    if (voiceSessionActive.current || mediaRecorder.current?.state === 'recording') return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Voice recording is not supported in this browser. You can still type to Ellie.');
      return;
    }
    setError('');
    setMessage('');
    audioChunks.current = [];
    voiceSessionActive.current = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (!voiceSessionActive.current || unmounted.current) { stream.getTracks().forEach(track => track.stop()); return; }
      const preferred = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find(type => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, preferred ? { mimeType: preferred } : undefined);
      mediaRecorder.current = recorder;
      voiceSessionActive.current = true;
      recorder.ondataavailable = event => { if (event.data.size) audioChunks.current.push(event.data); };
      recorder.onerror = () => {
        voiceSessionActive.current = false;
        if (unmounted.current) return;
        setListening(false);
        stream.getTracks().forEach(track => track.stop());
        mediaRecorder.current = null;
        setError('The recording was interrupted. Please try again.');
      };
      recorder.onstop = async () => {
        voiceSessionActive.current = false;
        stream.getTracks().forEach(track => track.stop());
        mediaRecorder.current = null;
        if (unmounted.current) { audioChunks.current = []; return; }
        setListening(false);
        const audio = new Blob(audioChunks.current, { type: recorder.mimeType || 'audio/webm' });
        audioChunks.current = [];
        if (!audio.size) { setError('No audio was captured. Please try recording again.'); return; }
        setWorking(true);
        setTranscribing(true);
        try {
          const result = await apiPostAudio<{ transcript: string }>('/intelligence/ellie/transcribe', audio);
          if (unmounted.current) return;
          setMessage(result.transcript || '');
          if (!result.transcript) setError('No clear speech was detected. Please try again or type your message.');
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : 'We could not transcribe that recording. Please try again.');
        } finally { setWorking(false); setTranscribing(false); }
      };
      recorder.start(250);
      setListening(true);
    } catch (cause) {
      voiceSessionActive.current = false;
      if (unmounted.current) return;
      setListening(false);
      setError(cause instanceof Error && cause.name === 'NotAllowedError'
        ? 'Microphone access was denied. Allow microphone access in your browser settings, then try again.'
        : 'Could not start the microphone. Check your browser permissions and try again.');
    }
  };
  useEffect(() => {
    const question = askOnArrival.current;
    if (!restored || !question || !canSend) return;
    askOnArrival.current = '';
    // Changed or already sent by hand in the meantime: leave it to them.
    if (message !== question) return;
    setMessage(''); void sendToEllie(question);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restored, canSend]);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = message.trim();
    if (!value || !canSend || working) return;
    stopListening();
    setMessage('');
    const input = event.currentTarget.querySelector('textarea');
    if (input) input.style.height = 'auto';
    void sendToEllie(value);
  };

  return <div className="ellie-page ellie-dispatch">
    <section className="ellie-dialog" aria-labelledby="ellie-page-title">
      <header className="ellie-dialog-header">
        <div className="ellie-chat-identity">
          <span className="ellie-dispatch-mark"><EllieFlowmark className="ellie-chat-flowmark"/></span>
          <div><h1 id="ellie-page-title">Ellie</h1><p>Investigate, understand and plan next steps</p></div>
          <EllieActivitySignal organizationId={organizationId} canApprove={canApprove} canReadSituations={canReadSituations} checking={checking}/>
        </div>
        <div className="ellie-dialog-toolbar">
          {(canSend || conversations.length > 0) && <label className="ellie-voice-picker">
            <select aria-label="Choose a saved Ellie conversation" value={conversationId} onChange={event => void loadConversation(event.target.value)} disabled={working || conversationLoading}>
              <option value="" disabled={!canSend}>{canSend ? 'Conversation history' : 'Choose a conversation'}</option>
              {conversations.map(item => <option key={item.id} value={item.id}>{item.title || 'Untitled conversation'}</option>)}
            </select>
          </label>}
          {canSend && <button type="button" className="ellie-type-button" onClick={startNewConversation} disabled={working}><Plus aria-hidden="true" size={16}/>New chat</button>}
        </div>
      </header>
      <div className="ellie-dialog-body">
        {canReadMessageLinks && <EllieMessageContext organizationId={organizationId}/>}
        {canSend && <details className="ellie-dispatch-context">
          <summary><BookOpen size={16} aria-hidden="true"/> Workspace context <ChevronDown size={14} aria-hidden="true"/></summary>
          <EllieMarketReview key={organizationId} organizationId={organizationId}/>
        </details>}
        <div className="ellie-dispatch-thread" role="region" aria-label="Conversation" aria-busy={conversationLoading || working}>
          {conversationLoading && <p className="ellie-dialog-working" role="status"><span className="home-loader" aria-hidden="true"/> Opening your conversation…</p>}
          {!conversationLoading && conversationMessages.length === 0 && !working && !error && (() => {
            const modelLabels = awareness?.situational?.operatingModelLabels ?? [];
            const areaCount = awareness?.situational?.enabledCapabilityCount ?? awareness?.counts?.enabledCapabilityCount ?? 0;
            const prompts = smartPromptsForModel(
              awareness?.situational?.operatingModelKeys ?? [],
              awareness?.situational?.signals ?? [],
            );
            const contextLine = modelLabels.length
              ? `Aware of ${modelLabels.join(' · ')}${areaCount ? ` · ${areaCount} work areas` : ''}`
              : areaCount
                ? `Aware of ${areaCount} active work areas`
                : '';
            return <div className="ellie-dialog-empty">
              <EllieFlowmark className="ellie-empty-flowmark"/>
              <h2>{canSend ? 'What should we work through?' : 'Ellie is read-only for your role'}</h2>
              <p>{canSend ? 'Ask Ellie to explain patterns, spot what’s out of place, or plan your next step.' : conversations.length ? 'Choose a saved conversation to read it.' : 'You don’t have any saved conversations in this workspace.'}</p>
              {contextLine && <p className="ellie-awareness-line">{contextLine}</p>}
              {canSend && prompts.length > 0 && (
                <div className="ellie-starter-prompts" aria-label="Suggested questions">
                  {prompts.map(prompt => (
                    <button key={prompt} type="button" className="ellie-starter-prompt" disabled={working} onClick={() => void sendToEllie(prompt)}>
                      {prompt}
                    </button>
                  ))}
                </div>
              )}
            </div>;
          })()}
          {conversationMessages.map(item => {
            const displayText = ellieMessageDisplayText(item.content, item.role);
            const actions = nativeActionIds(item);
            const hasEvidence = item.role === 'ASSISTANT' && (!!item.sources?.length || item.sourcesUnavailable);
            return <article key={item.id} ref={item.id === lastQuestionId ? latestQuestion : undefined} className={item.role === 'USER' ? 'ellie-dialog-answer ellie-dialog-user-message' : 'ellie-dialog-answer'}>
              <header>{item.role === 'USER' ? 'You' : item.role === 'SYSTEM' ? 'System note' : <><EllieFlowmark compact /> Ellie</>}</header>
              <p>{displayText}</p>
              {toolsToOpen(item).length > 0 && <div className="button-row ellie-open-tools">{toolsToOpen(item).map(tool => <Link key={tool.to} className="button button-light" to={tool.to}>{tool.label}</Link>)}</div>}
              {item.metadata?.attentionList === true && !!item.sources?.length && !toolsToOpen(item).length && <EllieSourceLinks sources={item.sources} heading="Open"/>}
              {hasEvidence && item.metadata?.attentionList !== true && <details className="ellie-dispatch-evidence"><summary><BookOpen size={16} aria-hidden="true"/> Supporting records {item.sources?.length ? '· ' + item.sources.length : ''}<ChevronDown size={14} aria-hidden="true"/></summary>
                <EllieSourceLinks sources={item.sources} unavailable={item.sourcesUnavailable}/>
              </details>}
              {canSend && actions.map(actionId => <EllieNativeActionReview key={actionId} organizationId={organizationId} conversationId={conversationId} actionId={actionId}/>)}
              {item.role === 'USER' && item.metadata?.deliveryStatus === 'COMPLETED' && item.metadata?.recordLookup !== true && item.metadata?.attentionList !== true && conversationId && canSend && canProposeNative && actions.length === 0 && <div className="ellie-dialog-actions"><button type="button" className="ellie-type-button" title="Save this as a request for approval. Nothing changes until it’s approved." onClick={() => void requestEllieProposal(item.id)} disabled={working || proposalBusy === item.id}><ListChecks size={16} aria-hidden="true"/>{proposalBusy === item.id ? 'Preparing request…' : 'Create a request'}</button></div>}
              {item.role === 'USER' && proposalNotice?.messageId === item.id && <p className="ellie-dialog-error" role="alert">{proposalNotice.text}</p>}
              {item.role === 'USER' && item.metadata?.deliveryStatus === 'PENDING' && !working && <div className="ellie-dialog-actions">
                <span>{item.metadata.retryStalled ? 'Ellie didn’t finish this reply.' : 'Waiting for a reply from Ellie.'}</span>
                {item.metadata.retryStalled && canSend
                  ? <button type="button" className="ellie-type-button" onClick={() => void sendToEllie(item.content, item.id)} disabled={conversationLoading}>Retry question</button>
                  : <button type="button" className="ellie-type-button" onClick={() => void loadConversation(conversationId)} disabled={conversationLoading}>Check for reply</button>}
              </div>}
              {item.role === 'USER' && item.metadata?.deliveryStatus === 'FAILED' && <div className="ellie-dialog-actions"><span className="ellie-dialog-failed-status">This message was not completed.</span>{canSend && <button type="button" className="ellie-type-button" onClick={() => void sendToEllie(item.content, item.id)} disabled={working}><Send size={15} aria-hidden="true"/> Retry</button>}</div>}
              {item.role === 'ASSISTANT' && <div className="ellie-dialog-actions"><button type="button" className="ellie-type-button" onClick={() => speakText(displayText)}><Volume2 size={16} aria-hidden="true"/> Listen</button></div>}
            </article>;
          })}
          {pendingQuestion && <article ref={pendingArticle} className="ellie-dialog-answer ellie-dialog-user-message">
            <header>You</header>
            <p>{ellieMessageDisplayText(pendingQuestion, 'USER')}</p>
          </article>}
          {working && !checking && <p className="ellie-dialog-working" role="status">{transcribing ? 'Transcribing your recording…' : 'Loading the conversation…'}</p>}
        </div>
        {error && <div className="ellie-dialog-error" role="alert">{error}</div>}
        {speaking && <div className="ellie-dialog-actions"><button type="button" className="ellie-type-button" onClick={() => { window.speechSynthesis.cancel(); setSpeaking(false); }}>Stop speaking</button></div>}
      </div>
      {canSend ? <form className="ellie-dialog-composer" onSubmit={submit}>
        <textarea value={message} onChange={event => { setMessage(event.target.value); const el = event.target; el.style.height = "auto"; el.style.height = Math.min(el.scrollHeight, 180) + "px"; }} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} placeholder="Message Ellie…" rows={1} maxLength={4000} aria-label="Message Ellie"/>
        <div className="ellie-chat-controls">
          <div><EvidenceIntake embedded compact /><button type="button" className="ellie-type-button" onClick={listening ? stopListening : talk} disabled={working}><Mic size={16} aria-hidden="true"/>{listening ? 'Stop' : 'Voice'}</button></div>
          <button type="submit" disabled={!message.trim() || working}><Send size={16} aria-hidden="true"/> Send</button>
        </div>
      </form> : <div className="ellie-read-only"><p>Ask a workspace administrator if you need to message Ellie.</p><Link className="tap-link" to="/workspace">Back to Home</Link></div>}
    </section>
  </div>;
}
