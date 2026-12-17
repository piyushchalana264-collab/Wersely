import { useCallback, useEffect, useRef, useState } from 'react';
import { CopyrightSection, PrivacySection, RulesSection, TermsSection } from './Legal';
import {
  Ban, Bell, Check, Flag, Loader2, MessageCircle, Mic, MicOff, Phone,
  PhoneOff, RotateCcw, Search, Send, ShieldCheck, Trash2, UserPlus,
  Users, Volume2, X,
} from 'lucide-react';
import { GENDER_OPTIONS, STICKERS, loadProfile, rankFor, setGender, updateProfile, type Gender } from './personal';
import { detectRegion } from './festivals';
import StickerArt from './StickerArt';

// Wersely Social (server edition). Optional FREE profile — no email, no
// lengthy signup; PDF tools never need one. The username is chosen once
// and is PERMANENT (server rejects changes; reserved/look-alike names are
// refused). All other profile info is asked once at setup/creation and
// afterwards edited only in profile/settings — never re-asked. Optional
// bio + "open to add
// friends" toggle control People-directory discovery. Chat only between
// accepted friends, unlimited messages per day. Messages disappear after
// 24 hours (deleted server-side 24 hours after sending, for both people).
// Server-side safety blocks offensive content, personal data (phone numbers
// in any region, emails, bank/OTP/ID details) and illegal solicitation
// before delivery. Social handles move only via consent-based Exchange
// socials (both accept, terms recorded) — never as free text.
// Chat screenshot shield is BEST-EFFORT only: a web page cannot guarantee
// a blank OS screenshot. We blank/blur the chat when the tab/window loses
// focus, blank + try to clear the clipboard on PrintScreen, lock
// selection/copy/context-menu/long-press in the message list, watermark
// it with the viewer's username + date, and blank chat when printing.
// The other person could still photograph the screen — copy says so.
// Voice calls are WebRTC audio-only + peer-to-peer between accepted
// friends (server relays signaling only, never records/monitors), and
// message toasts/notifications are opt-in with a hide-preview privacy
// toggle. Both live in SocialAlerts below so they work on every page.

const TOKEN_KEY = 'wersely-social-token';

/** Erase every Wersely key from this browser (local profile/setup,
 * stickers/rank, wallpaper, recent tools, social token) so the next
 * visit is a brand-new one-time setup. Used by account deletion and by
 * "Reset this device". */
function clearDeviceData() {
  for (const store of [window.localStorage, window.sessionStorage]) {
    try {
      const keys: string[] = [];
      for (let i = 0; i < store.length; i += 1) {
        const key = store.key(i);
        if (key && key.startsWith('wersely')) keys.push(key);
      }
      keys.forEach((key) => store.removeItem(key));
    } catch { /* private mode etc. — nothing more we can clear */ }
  }
}

interface SocialUser {
  id: number;
  username: string;
  username_permanent?: boolean;
  dp_sticker: string | null;
  bio?: string | null;
  open_to_friends?: boolean;
  show_rank?: boolean;
  rank_label?: string | null;
  gender?: string | null;
  relationship?: string;
  friendship_id?: number;
  last_message?: string | null;
  last_at?: number | null;
}

interface Exchange {
  id: number;
  platform: string;
  status: 'pending' | 'accepted' | 'declined' | 'revoked';
  i_am_requester: boolean;
  my_handle: string | null;
  their_handle: string | null;
}

const EXCHANGE_PLATFORMS = ['Instagram', 'X', 'YouTube', 'LinkedIn',
  'Facebook', 'Snapchat', 'Discord', 'GitHub'];

interface Message {
  id: number;
  sender_id: number;
  recipient_id: number;
  kind?: 'text' | 'gif';
  body: string;
  gif_id?: string | null;
  gif?: { id: string; title: string; category: string; url: string } | null;
  created_at: number;
  expires_at?: number;
}

const MESSAGE_TTL_SECONDS = 24 * 3600;
const isLiveMessage = (m: Message) =>
  m.created_at > Date.now() / 1000 - MESSAGE_TTL_SECONDS;

interface GifItem {
  id: string; title: string; category: string; keywords: string;
  emoji: string; url: string;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = localStorage.getItem(TOKEN_KEY);
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.detail || `Request failed (${res.status}).`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

function UserAvatar({ user, size = 'h-11 w-11' }: { user: SocialUser; size?: string }) {
  const sticker = STICKERS.find((s) => s.id === user.dp_sticker);
  if (sticker) {
    return (
      <span className={`inline-block shrink-0 overflow-hidden rounded-full ring-2 ring-white ${size}`} title={sticker.name}>
        <StickerArt sticker={sticker} />
      </span>
    );
  }
  return (
    <span className={`grid shrink-0 place-items-center rounded-full bg-accent font-display font-semibold text-white ring-2 ring-white ${size}`} aria-hidden>
      {(user.username[0] || 'W').toUpperCase()}
    </span>
  );
}

function UserRow({ user, children }: { user: SocialUser; children?: React.ReactNode }) {
  return (
    <li className="flex items-center gap-3 rounded-2xl border border-ink/5 bg-white px-4 py-3 shadow-card">
      <UserAvatar user={user} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold">{user.username}</p>
        {user.rank_label && (
          <p className="text-xs text-ink/50">{user.rank_label}</p>
        )}
        {user.bio && (
          <p className="mt-0.5 line-clamp-2 text-sm text-ink/65">{user.bio}</p>
        )}
        {user.last_message && (
          <p className="mt-0.5 truncate text-sm text-ink/55">{user.last_message}</p>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap justify-end gap-1.5">{children}</div>
    </li>
  );
}

const btn = 'inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition active:scale-95 disabled:opacity-50';
const btnDark = `${btn} bg-ink text-paper hover:bg-accent`;
const btnLight = `${btn} border border-ink/15 bg-white hover:border-accent hover:text-accent`;

// ------------------------------------------------- message alerts + calls
// Global layer (rendered by App on every page while signed in):
//  * Message toast when a friend messages you — sender DP/name + short
//    preview, tap opens that chat, auto-dismisses, max 3 stacked.
//    Optional gentle sound, optional browser Notification (opt-in in
//    Friends settings, only while a Wersely tab is open — no push
//    server), and a privacy toggle to hide preview text. Never fires
//    for your own messages or the chat already open.
//  * Voice calls: WebRTC audio-only, peer-to-peer, accepted friends
//    only. The server relays signaling only; audio is never recorded
//    or monitored by Wersely. Incoming popup works on any page.
const ALERT_PREFS_KEY = 'wersely-alert-prefs';
const OPEN_CHAT_KEY = 'wersely-open-chat';

interface AlertPrefs { sound: boolean; hidePreview: boolean }

function loadAlertPrefs(): AlertPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(ALERT_PREFS_KEY) || '{}');
    return { sound: raw.sound === true, hidePreview: raw.hidePreview === true };
  } catch { return { sound: false, hidePreview: false }; }
}

function saveAlertPrefs(prefs: AlertPrefs) {
  try { localStorage.setItem(ALERT_PREFS_KEY, JSON.stringify(prefs)); } catch { /* private mode */ }
  window.dispatchEvent(new CustomEvent('wersely-alert-prefs', { detail: prefs }));
}

let chimeCtx: AudioContext | null = null;
function playChime() {
  try {
    const Ctx = window.AudioContext
      || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    chimeCtx = chimeCtx || new Ctx();
    if (chimeCtx.state === 'suspended') void chimeCtx.resume();
    const t = chimeCtx.currentTime;
    [880, 1174.66].forEach((freq, i) => {
      const osc = chimeCtx!.createOscillator();
      const gain = chimeCtx!.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t + i * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.08, t + i * 0.14 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.14 + 0.35);
      osc.connect(gain).connect(chimeCtx!.destination);
      osc.start(t + i * 0.14);
      osc.stop(t + i * 0.14 + 0.4);
    });
  } catch { /* sound is best-effort */ }
}

function openChatFromAlert(user: SocialUser) {
  try { sessionStorage.setItem(OPEN_CHAT_KEY, JSON.stringify(user)); } catch { /* ignore */ }
  if (window.location.hash !== '#/friends') window.location.hash = '#/friends';
  window.dispatchEvent(new CustomEvent('wersely-open-chat', { detail: user }));
}

interface MessageToast {
  id: number; // message id — dedupe key
  from: SocialUser;
  preview: string;
}

type CallPhase = 'calling' | 'incoming' | 'active';
interface CallState {
  id: string | null;
  peer: SocialUser;
  phase: CallPhase;
  offer?: string;
  startedAt: number | null; // active-call timer start (ms)
  muted: boolean;
  busy: boolean; // connecting / answering
}

interface ConversationEntry extends SocialUser {
  last_message_id?: number | null;
  last_sender_id?: number | null;
}

function formatCallTime(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function SocialAlerts() {
  const [toasts, setToasts] = useState<MessageToast[]>([]);
  const [call, setCall] = useState<CallState | null>(null);
  const [callNotice, setCallNotice] = useState('');
  const [now, setNow] = useState(Date.now());
  const prefsRef = useRef<AlertPrefs>(loadAlertPrefs());
  const seenRef = useRef<Map<number, number> | null>(null); // friendId -> last message id
  const tokenRef = useRef<string | null>(null);
  const callRef = useRef<CallState | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const iceCursorRef = useRef(0);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const remoteSetRef = useRef(false);
  const rungRef = useRef<string | null>(null);
  const localIceBufferRef = useRef<Array<Record<string, unknown>>>([]);

  const setCallBoth = useCallback((next: CallState | null) => {
    callRef.current = next;
    setCall(next);
  }, []);

  const flashNotice = useCallback((text: string) => {
    setCallNotice(text);
    window.setTimeout(() => setCallNotice(''), 6000);
  }, []);

  const cleanupCall = useCallback((notice?: string) => {
    try { pcRef.current?.close(); } catch { /* already closed */ }
    pcRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (audioRef.current) audioRef.current.srcObject = null;
    iceCursorRef.current = 0;
    pendingIceRef.current = [];
    remoteSetRef.current = false;
    rungRef.current = null;
    localIceBufferRef.current = [];
    setCallBoth(null);
    if (notice) flashNotice(notice);
  }, [flashNotice, setCallBoth]);

  const endCall = useCallback(async (notice?: string) => {
    const current = callRef.current;
    if (current?.id) {
      try { await api(`/api/social/calls/${current.id}/end`, { method: 'POST' }); }
      catch { /* server expiry cleans up anyway */ }
    }
    cleanupCall(notice);
  }, [cleanupCall]);

  useEffect(() => {
    const onPrefs = (e: Event) => {
      prefsRef.current = (e as CustomEvent<AlertPrefs>).detail;
    };
    window.addEventListener('wersely-alert-prefs', onPrefs);
    const onEnd = () => { void endCall(); };
    window.addEventListener('wersely-end-call', onEnd);
    return () => {
      window.removeEventListener('wersely-alert-prefs', onPrefs);
      window.removeEventListener('wersely-end-call', onEnd);
    };
  }, [endCall]);

  // ---- message toasts: poll conversations, diff against baseline ----
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      const token = localStorage.getItem(TOKEN_KEY);
      if (!token) { seenRef.current = null; tokenRef.current = null; return; }
      if (token !== tokenRef.current) { // signed in as someone (new)
        tokenRef.current = token;
        seenRef.current = null;
      }
      try {
        const data = await api<{ me_id: number; conversations: ConversationEntry[] }>(
          '/api/social/conversations');
        if (!alive) return;
        const first = seenRef.current === null;
        const seen = seenRef.current || new Map<number, number>();
        const openChatId = (window as unknown as { __werselyOpenChatId?: number })
          .__werselyOpenChatId;
        for (const conv of data.conversations) {
          const lastId = conv.last_message_id || 0;
          const prev = seen.get(conv.id) || 0;
          seen.set(conv.id, Math.max(prev, lastId));
          if (first || !lastId || lastId <= prev) continue;
          if (conv.last_sender_id === data.me_id) continue; // own message
          if (openChatId === conv.id && !document.hidden) continue; // reading it
          const preview = prefsRef.current.hidePreview
            ? 'New message'
            : (conv.last_message || 'New message').slice(0, 90);
          setToasts((prevToasts) => {
            if (prevToasts.some((t) => t.id === lastId)) return prevToasts;
            return [...prevToasts, { id: lastId, from: conv, preview }].slice(-3);
          });
          window.setTimeout(() => {
            setToasts((prevToasts) => prevToasts.filter((t) => t.id !== lastId));
          }, 7000);
          if (prefsRef.current.sound) playChime();
          if (document.hidden && 'Notification' in window
              && Notification.permission === 'granted') {
            try {
              const note = new Notification(`${conv.username} · Wersely`, {
                body: preview,
                tag: `wersely-msg-${conv.id}`,
              });
              note.onclick = () => {
                window.focus();
                openChatFromAlert(conv);
                note.close();
              };
            } catch { /* notifications are best-effort */ }
          }
        }
        seenRef.current = seen;
      } catch { /* session may have expired; stay quiet */ }
    };
    poll();
    const id = window.setInterval(poll, 5000);
    return () => { alive = false; window.clearInterval(id); };
  }, []);

  // ---- WebRTC helpers ----
  const getMic = async (): Promise<MediaStream> => {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Voice calls need a secure (HTTPS) connection and a microphone.');
    }
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        throw new Error('Microphone permission was denied. Allow microphone access for Wersely in your browser settings, then try again.');
      }
      if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        throw new Error('No microphone was found on this device.');
      }
      throw new Error('Could not start your microphone. Please try again.');
    }
  };

  const makePeer = async (callIdRef: { current: string | null }) => {
    const config = await api<{ ice_servers: RTCIceServer[] }>('/api/social/calls/config');
    const pc = new RTCPeerConnection({ iceServers: config.ice_servers });
    pc.ontrack = (e) => {
      if (audioRef.current && e.streams[0]) {
        audioRef.current.srcObject = e.streams[0];
        void audioRef.current.play().catch(() => { /* user gesture may be needed */ });
      }
    };
    pc.onicecandidate = (e) => {
      if (!e.candidate) return;
      const payload = {
        candidate: e.candidate.candidate,
        sdp_mid: e.candidate.sdpMid,
        sdp_mline_index: e.candidate.sdpMLineIndex,
        username_fragment: e.candidate.usernameFragment,
      };
      const callId = callIdRef.current;
      if (!callId) { // gathered before the server created the call
        localIceBufferRef.current.push(payload);
        return;
      }
      void api(`/api/social/calls/${callId}/ice`, {
        method: 'POST', body: JSON.stringify(payload),
      }).catch(() => { /* candidate relay is best-effort */ });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        void endCall('Call could not connect. Some strict networks need a TURN server — ask the site owner, or try another network.');
      }
    };
    pcRef.current = pc;
    return pc;
  };

  const flushPendingIce = async () => {
    const pc = pcRef.current;
    if (!pc || !remoteSetRef.current) return;
    const queued = pendingIceRef.current;
    pendingIceRef.current = [];
    for (const cand of queued) {
      try { await pc.addIceCandidate(cand); } catch { /* stale candidate */ }
    }
  };

  const startCall = useCallback(async (peer: SocialUser) => {
    if (callRef.current) { flashNotice('You are already in a call.'); return; }
    const callIdRef = { current: null as string | null };
    setCallBoth({ id: null, peer, phase: 'calling', startedAt: null, muted: false, busy: true });
    try {
      const stream = await getMic();
      streamRef.current = stream;
      const pc = await makePeer(callIdRef);
      stream.getAudioTracks().forEach((t) => pc.addTrack(t, stream));
      const offer = await pc.createOffer({ offerToReceiveAudio: true });
      await pc.setLocalDescription(offer);
      const data = await api<{ call_id: string }>(`/api/social/calls/${peer.id}`, {
        method: 'POST',
        body: JSON.stringify({ sdp_offer: offer.sdp || '' }),
      });
      callIdRef.current = data.call_id;
      // Relay ICE candidates gathered before the call existed.
      const buffered = localIceBufferRef.current;
      localIceBufferRef.current = [];
      for (const payload of buffered) {
        void api(`/api/social/calls/${data.call_id}/ice`, {
          method: 'POST', body: JSON.stringify(payload),
        }).catch(() => { /* candidate relay is best-effort */ });
      }
      setCallBoth({ id: data.call_id, peer, phase: 'calling', startedAt: null, muted: false, busy: false });
    } catch (err) {
      cleanupCall(err instanceof Error ? err.message : 'Could not start the call.');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cleanupCall, flashNotice, setCallBoth]);

  useEffect(() => {
    const onStart = (e: Event) => {
      void startCall((e as CustomEvent<SocialUser>).detail);
    };
    window.addEventListener('wersely-start-call', onStart);
    return () => window.removeEventListener('wersely-start-call', onStart);
  }, [startCall]);

  const acceptCall = async () => {
    const current = callRef.current;
    if (!current?.id || !current.offer) return;
    const callIdRef = { current: current.id as string | null };
    setCallBoth({ ...current, busy: true });
    try {
      const stream = await getMic();
      streamRef.current = stream;
      const pc = await makePeer(callIdRef);
      stream.getAudioTracks().forEach((t) => pc.addTrack(t, stream));
      await pc.setRemoteDescription({ type: 'offer', sdp: current.offer });
      remoteSetRef.current = true;
      await flushPendingIce();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await api(`/api/social/calls/${current.id}/answer`, {
        method: 'POST',
        body: JSON.stringify({ sdp_answer: answer.sdp || '' }),
      });
      setCallBoth({ ...current, phase: 'active', startedAt: Date.now(), busy: false });
    } catch (err) {
      try { await api(`/api/social/calls/${current.id}/decline`, { method: 'POST' }); }
      catch { /* ring expiry cleans up */ }
      cleanupCall(err instanceof Error ? err.message : 'Could not answer the call.');
    }
  };

  const declineCall = async () => {
    const current = callRef.current;
    if (current?.id) {
      try { await api(`/api/social/calls/${current.id}/decline`, { method: 'POST' }); }
      catch { /* ring expiry cleans up */ }
    }
    cleanupCall();
  };

  const toggleMute = () => {
    const current = callRef.current;
    if (!current) return;
    const muted = !current.muted;
    streamRef.current?.getAudioTracks().forEach((t) => { t.enabled = !muted; });
    setCallBoth({ ...current, muted });
  };

  // ---- incoming-call poll (any page, while signed in & not in a call) ----
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      if (!localStorage.getItem(TOKEN_KEY)) {
        if (callRef.current) cleanupCall();
        return;
      }
      if (callRef.current && callRef.current.phase !== 'incoming') return;
      try {
        const data = await api<{ calls: Array<{
          call_id: string; from: SocialUser; sdp_offer: string;
        }> }>('/api/social/calls/incoming');
        if (!alive) return;
        const incoming = data.calls[0];
        if (incoming) {
          if (callRef.current?.id !== incoming.call_id) {
            setCallBoth({
              id: incoming.call_id, peer: incoming.from, phase: 'incoming',
              offer: incoming.sdp_offer, startedAt: null, muted: false, busy: false,
            });
            if (rungRef.current !== incoming.call_id) {
              rungRef.current = incoming.call_id;
              try { navigator.vibrate?.([200, 120, 200]); } catch { /* unsupported */ }
              if (prefsRef.current.sound) playChime();
            }
          }
        } else if (callRef.current?.phase === 'incoming') {
          cleanupCall('Missed call — it stopped ringing.');
        }
      } catch { /* stay quiet; next poll retries */ }
    };
    poll();
    const id = window.setInterval(poll, 2500);
    return () => { alive = false; window.clearInterval(id); };
  }, [cleanupCall, setCallBoth]);

  // ---- call status + peer ICE poll while calling/active ----
  useEffect(() => {
    if (!call?.id || call.phase === 'incoming') return;
    let alive = true;
    const callId = call.id;
    const poll = async () => {
      try {
        const data = await api<{
          status: string; sdp_answer: string | null;
          peer_ice: Array<{ seq: number; candidate: string;
            sdp_mid: string | null; sdp_mline_index: number | null;
            username_fragment: string | null }>;
          ice_next: number;
        }>(`/api/social/calls/${callId}?ice_after=${iceCursorRef.current}`);
        if (!alive || callRef.current?.id !== callId) return;
        iceCursorRef.current = data.ice_next;
        for (const cand of data.peer_ice) {
          const init: RTCIceCandidateInit = {
            candidate: cand.candidate,
            sdpMid: cand.sdp_mid ?? undefined,
            sdpMLineIndex: cand.sdp_mline_index ?? undefined,
            usernameFragment: cand.username_fragment ?? undefined,
          };
          if (remoteSetRef.current && pcRef.current) {
            try { await pcRef.current.addIceCandidate(init); }
            catch { /* stale candidate */ }
          } else {
            pendingIceRef.current.push(init);
          }
        }
        const current = callRef.current;
        if (!current) return;
        if (data.status === 'active' && current.phase === 'calling') {
          if (data.sdp_answer && pcRef.current && !remoteSetRef.current) {
            await pcRef.current.setRemoteDescription(
              { type: 'answer', sdp: data.sdp_answer });
            remoteSetRef.current = true;
            await flushPendingIce();
          }
          setCallBoth({ ...current, phase: 'active', startedAt: Date.now() });
        } else if (data.status === 'declined') {
          cleanupCall(`${current.peer.username} declined the call.`);
        } else if (data.status === 'expired') {
          cleanupCall('No answer — the call stopped ringing after 45 seconds.');
        } else if (data.status === 'ended') {
          cleanupCall('Call ended.');
        }
      } catch { /* transient; next poll retries */ }
    };
    poll();
    const id = window.setInterval(poll, 1000);
    return () => { alive = false; window.clearInterval(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call?.id, call?.phase]);

  // Timer tick + hang up cleanly if the tab closes mid-call.
  useEffect(() => {
    if (!call) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    const onUnload = () => {
      const current = callRef.current;
      const token = localStorage.getItem(TOKEN_KEY);
      if (current?.id && token) {
        void fetch(`/api/social/calls/${current.id}/end`, {
          method: 'POST', keepalive: true,
          headers: { Authorization: `Bearer ${token}` },
        }).catch(() => { /* ring expiry cleans up */ });
      }
    };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [call]);

  return (
    <>
      <audio ref={audioRef} autoPlay playsInline className="hidden" />
      <div aria-live="polite" className="pointer-events-none fixed right-3 top-20 z-[70] flex w-[min(92vw,340px)] flex-col gap-2 sm:right-5">
        {toasts.map((toast) => (
          <div key={toast.id}
            className="celebration-pop pointer-events-auto flex items-start gap-3 rounded-2xl border border-ink/10 bg-white p-3 shadow-lift">
            <button type="button" className="flex min-w-0 flex-1 items-start gap-3 text-left"
              onClick={() => {
                setToasts((prev) => prev.filter((t) => t.id !== toast.id));
                openChatFromAlert(toast.from);
              }}>
              <UserAvatar user={toast.from} size="h-10 w-10" />
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold">{toast.from.username}</span>
                <span className="block truncate text-sm text-ink/60">{toast.preview}</span>
                <span className="block text-[11px] font-medium text-accent">Tap to open chat</span>
              </span>
            </button>
            <button type="button" aria-label="Dismiss message alert"
              onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))}
              className="grid min-h-[36px] min-w-[36px] place-items-center rounded-full text-ink/40 hover:text-ink">
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
        {callNotice && !call && (
          <p role="status" className="pointer-events-auto rounded-2xl border border-ink/10 bg-ink px-4 py-3 text-sm font-medium text-paper shadow-lift">
            {callNotice}
          </p>
        )}
      </div>

      {call && (
        <div role="dialog" aria-modal="false"
          aria-label={call.phase === 'incoming'
            ? `Incoming voice call from ${call.peer.username}`
            : `Voice call with ${call.peer.username}`}
          className="celebration-pop fixed bottom-4 left-1/2 z-[80] w-[min(94vw,380px)] -translate-x-1/2 rounded-3xl border border-ink/10 bg-white p-5 shadow-lift sm:bottom-6">
          <div className="flex items-center gap-3">
            <UserAvatar user={call.peer} size="h-14 w-14" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-display text-xl font-semibold">{call.peer.username}</p>
              <p className="text-sm text-ink/55">
                {call.phase === 'incoming' && '📞 Incoming voice call…'}
                {call.phase === 'calling' && (call.busy ? 'Connecting…' : 'Calling… ringing up to 45 seconds')}
                {call.phase === 'active' && (
                  <>Voice call · {formatCallTime(now - (call.startedAt || now))}
                    {call.muted ? ' · muted' : ''}</>
                )}
              </p>
            </div>
          </div>
          <p className="mt-3 text-[11px] leading-relaxed text-ink/45">
            Audio-only, friends-only, peer-to-peer. Wersely never records or
            monitors calls — you’re responsible for what you say; end, block
            &amp; report if anything feels wrong.
          </p>
          {call.phase === 'incoming' ? (
            <div className="mt-4 flex gap-2">
              <button type="button" disabled={call.busy} onClick={acceptCall}
                className="flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-full bg-emerald-600 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-700 active:scale-95 disabled:opacity-50">
                {call.busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Phone className="h-4 w-4" />}
                Accept
              </button>
              <button type="button" disabled={call.busy} onClick={declineCall}
                className="flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-full bg-red-600 py-2.5 text-sm font-semibold text-white transition hover:bg-red-700 active:scale-95 disabled:opacity-50">
                <PhoneOff className="h-4 w-4" /> Decline
              </button>
            </div>
          ) : (
            <div className="mt-4 flex gap-2">
              <button type="button" onClick={toggleMute} disabled={call.phase !== 'active'}
                aria-pressed={call.muted}
                className="flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-full border border-ink/15 bg-white py-2.5 text-sm font-semibold transition hover:border-accent active:scale-95 disabled:opacity-50">
                {call.muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                {call.muted ? 'Unmute' : 'Mute'}
              </button>
              <button type="button" onClick={() => void endCall('Call ended.')}
                className="flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-full bg-red-600 py-2.5 text-sm font-semibold text-white transition hover:bg-red-700 active:scale-95">
                <PhoneOff className="h-4 w-4" /> End call
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

export default function SocialPage() {
  const [me, setMe] = useState<SocialUser | null>(null);
  const [checking, setChecking] = useState(true);
  const [mode, setMode] = useState<'login' | 'register'>('register');
  const [setup] = useState(() => loadProfile());
  const setupDone = setup.setupDone;
  const lockedUsername = setup.username || '';
  const [username, setUsername] = useState(lockedUsername);
  const [password, setPassword] = useState('');
  // Region is auto-detected silently (settings override on homepage);
  // it is never displayed on profiles, People, friends or chat.
  const region = loadProfile().region || detectRegion();
  const [gender, setGenderChoice] = useState<string>(() => loadProfile().gender || '');
  const [bio, setBio] = useState('');
  const [openToFriends, setOpenToFriends] = useState(() => loadProfile().socialOpen);
  const [showRank, setShowRank] = useState(true);
  const [people, setPeople] = useState<SocialUser[]>([]);
  const [peopleTotal, setPeopleTotal] = useState(0);
  const [peopleQuery, setPeopleQuery] = useState('');
  const [bioDraft, setBioDraft] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SocialUser[]>([]);
  const [friends, setFriends] = useState<SocialUser[]>([]);
  const [incoming, setIncoming] = useState<SocialUser[]>([]);
  const [outgoing, setOutgoing] = useState<SocialUser[]>([]);
  const [blocked, setBlocked] = useState<SocialUser[]>([]);
  const [chatWith, setChatWith] = useState<SocialUser | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const [showGifs, setShowGifs] = useState(false);
  const [gifs, setGifs] = useState<GifItem[]>([]);
  const [gifQuery, setGifQuery] = useState('');
  const [gifCategory, setGifCategory] = useState('all');
  const [chatError, setChatError] = useState('');
  const [chatShielded, setChatShielded] = useState(false);
  const [termsOk, setTermsOk] = useState(false);
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [showExchangeForm, setShowExchangeForm] = useState(false);
  const [exPlatform, setExPlatform] = useState('Instagram');
  const [exHandle, setExHandle] = useState('');
  const [exTermsOk, setExTermsOk] = useState(false);
  const [acceptHandle, setAcceptHandle] = useState('');
  const [acceptTermsOk, setAcceptTermsOk] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [showReset, setShowReset] = useState(false);
  const [alertPrefs, setAlertPrefs] = useState<AlertPrefs>(() => loadAlertPrefs());
  const [notifPerm, setNotifPerm] = useState<string>(
    () => ('Notification' in window ? Notification.permission : 'unsupported'));
  const lastIdRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  const refreshFriends = useCallback(async () => {
    try {
      const data = await api<{ friends: SocialUser[]; incoming: SocialUser[];
        outgoing: SocialUser[]; blocked: SocialUser[] }>('/api/social/friends');
      setFriends(data.friends);
      setIncoming(data.incoming);
      setOutgoing(data.outgoing);
      setBlocked(data.blocked);
    } catch { /* session may have expired; handled by me check */ }
  }, []);

  const refreshPeople = useCallback(async (q = '', offset = 0) => {
    try {
      const data = await api<{ people: SocialUser[]; total: number }>(
        `/api/social/people?q=${encodeURIComponent(q)}&limit=20&offset=${offset}`);
      setPeople((prev) => (offset ? [...prev, ...data.people] : data.people));
      setPeopleTotal(data.total);
    } catch { /* session may have expired; handled by me check */ }
  }, []);

  useEffect(() => {
    (async () => {
      if (!localStorage.getItem(TOKEN_KEY)) { setChecking(false); return; }
      try {
        const data = await api<{ user: SocialUser }>('/api/social/me');
        setMe(data.user);
        await refreshFriends();
        await refreshPeople();
      } catch {
        localStorage.removeItem(TOKEN_KEY);
      } finally {
        setChecking(false);
      }
    })();
  }, [refreshFriends, refreshPeople]);

  useEffect(() => { setBioDraft(me?.bio || ''); }, [me?.id, me?.bio]);

  // Poll incoming requests + open chat (simple, reliable polling).
  useEffect(() => {
    if (!me) return;
    const id = window.setInterval(refreshFriends, 15000);
    return () => window.clearInterval(id);
  }, [me, refreshFriends]);

  useEffect(() => {
    if (!chatWith) return;
    let alive = true;
    const load = async () => {
      try {
        const data = await api<{ messages: Message[] }>(
          `/api/social/chat/${chatWith.id}?after_id=${lastIdRef.current}&limit=200`);
        if (!alive) return;
        if (data.messages.length) {
          lastIdRef.current = data.messages[data.messages.length - 1].id;
        }
        // Messages disappear after 24 hours — drop expired ones from
        // the open chat too, not just from the server.
        setMessages((prev) => {
          const seen = new Set(prev.map((m) => m.id));
          return [...prev, ...data.messages.filter((m) => !seen.has(m.id))]
            .filter(isLiveMessage);
        });
      } catch { /* keep polling quietly */ }
    };
    const loadExchanges = async () => {
      try {
        const data = await api<{ exchanges: Exchange[] }>(
          `/api/social/chat/${chatWith.id}/exchanges`);
        if (alive) setExchanges(data.exchanges);
      } catch { /* keep polling quietly */ }
    };
    load();
    loadExchanges();
    const id = window.setInterval(() => { load(); loadExchanges(); }, 3000);
    return () => { alive = false; window.clearInterval(id); };
  }, [chatWith]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  // Best-effort screenshot shield, chat only. A browser cannot fully
  // block OS screenshots (and never a photo of the screen), so this
  // blanks the message list whenever capture is likely: tab hidden,
  // window blur, page hide, print, and PrintScreen / common capture
  // shortcuts (also attempting to clear the clipboard). It unblanks
  // when the user returns focus to the chat.
  useEffect(() => {
    if (!chatWith) { setChatShielded(false); return; }
    let timer = 0;
    const shield = () => setChatShielded(true);
    const unshield = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!document.hidden && document.hasFocus()) setChatShielded(false);
      }, 250);
    };
    const shieldBriefly = () => {
      shield();
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!document.hidden && document.hasFocus()) setChatShielded(false);
      }, 2500);
    };
    const onVisibility = () => (document.hidden ? shield() : unshield());
    const onKey = (e: KeyboardEvent) => {
      const captureCombo =
        e.key === 'PrintScreen' ||
        ((e.metaKey || e.ctrlKey) && e.shiftKey &&
          ['3', '4', '5', 's', 'S'].includes(e.key));
      if (!captureCombo) return;
      shieldBriefly();
      // Best effort: overwrite a PrintScreen clipboard capture.
      try { navigator.clipboard?.writeText('').catch(() => {}); } catch { /* denied */ }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', shield);
    window.addEventListener('focus', unshield);
    window.addEventListener('pagehide', shield);
    window.addEventListener('beforeprint', shield);
    window.addEventListener('afterprint', unshield);
    window.addEventListener('keyup', onKey);
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', shield);
      window.removeEventListener('focus', unshield);
      window.removeEventListener('pagehide', shield);
      window.removeEventListener('beforeprint', shield);
      window.removeEventListener('afterprint', unshield);
      window.removeEventListener('keyup', onKey);
      window.removeEventListener('keydown', onKey);
    };
  }, [chatWith]);

  const auth = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(''); setBusy(true);
    try {
      // Asked once only: if homepage setup already answered gender /
      // open-to-friends, reuse those choices silently instead of asking
      // again here; they stay editable in the profile below.
      const chosenGender = setupDone ? (setup.gender || '') : gender;
      const chosenOpen = setupDone ? setup.socialOpen : openToFriends;
      if (mode === 'register') setGender((chosenGender || null) as Gender | null);
      const profile = loadProfile();
      const path = mode === 'register' ? '/api/social/register' : '/api/social/login';
      const body = mode === 'register'
        ? { username: username.trim(), password, region, dp_sticker: profile.dpStickerId,
            terms_accepted: termsOk, gender: chosenGender || null,
            bio: bio.trim() || null, open_to_friends: chosenOpen,
            show_rank: setupDone ? true : showRank,
            rank_label: rankFor(profile.merges).name }
        : { username: username.trim(), password };
      const data = await api<{ token: string; user: SocialUser }>(path, {
        method: 'POST', body: JSON.stringify(body),
      });
      localStorage.setItem(TOKEN_KEY, data.token);
      setMe(data.user);
      // The username is now selected once and permanent — mirror it into
      // the local profile so homepage setup never asks again either.
      updateProfile({
        username: data.user.username,
        setupDone: true,
        socialOpen: data.user.open_to_friends !== false,
        ...(data.user.dp_sticker && !profile.dpStickerId
          ? { dpStickerId: data.user.dp_sticker } : {}),
      });
      if (data.user.gender) {
        setGender(data.user.gender as Gender);
      }
      setPassword('');
      await refreshFriends();
      await refreshPeople();
      setNotice(mode === 'register'
        ? 'Your free Wersely Social profile is ready! Say hello to people below.'
        : `Welcome back, ${data.user.username}!`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    window.dispatchEvent(new CustomEvent('wersely-end-call'));
    try { await api('/api/social/logout', { method: 'POST' }); } catch { /* ignore */ }
    localStorage.removeItem(TOKEN_KEY);
    setMe(null); setChatWith(null); setMessages([]);
  };

  // Permanent account deletion: password + explicit confirmation on the
  // server cascade-deletes the account and all its social data; then this
  // browser is wiped too, so returning means a brand-new setup/profile.
  const deleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setDeleteError('');
    setDeleting(true);
    try {
      await api('/api/social/me/delete-account', {
        method: 'POST',
        body: JSON.stringify({ password: deletePassword, confirm: true }),
      });
      clearDeviceData();
      window.location.hash = '#/';
      window.location.reload();
    } catch (err) {
      setDeleteError(err instanceof Error
        ? err.message : 'Deletion failed. Your account was not deleted.');
      setDeleting(false);
    }
  };

  // Reset this device only: local profile/stickers/wallpaper/recent tools
  // and the saved sign-in are cleared; the account itself is NOT deleted
  // and can be signed into again.
  const resetDevice = async () => {
    if (me) {
      try { await api('/api/social/logout', { method: 'POST' }); } catch { /* ignore */ }
    }
    clearDeviceData();
    window.location.hash = '#/friends';
    window.location.reload();
  };

  const search = async () => {
    setError('');
    try {
      const data = await api<{ users: SocialUser[] }>(
        `/api/social/users/search?q=${encodeURIComponent(query.trim())}`);
      setResults(data.users);
      if (!data.users.length) setNotice('No users found with that name yet. Invite them to Wersely!');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed.');
    }
  };

  const act = async (fn: () => Promise<{ message?: string }>) => {
    setError(''); setNotice('');
    try {
      const data = await fn();
      if (data.message) setNotice(data.message);
      await refreshFriends();
      await refreshPeople(peopleQuery);
      if (query.trim()) await search();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    }
  };

  const saveProfilePatch = async (patch: Record<string, unknown>, note: string) => {
    setError(''); setNotice('');
    try {
      const data = await api<{ user: SocialUser }>('/api/social/me', {
        method: 'PATCH', body: JSON.stringify(patch),
      });
      setMe(data.user);
      setNotice(note);
      await refreshPeople(peopleQuery);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save your profile.');
    }
  };

  // Toast/notification tap opens that chat (also after navigating here).
  useEffect(() => {
    const w = window as unknown as { __werselyOpenChatId?: number };
    w.__werselyOpenChatId = chatWith?.id;
    return () => { w.__werselyOpenChatId = undefined; };
  }, [chatWith]);

  useEffect(() => {
    if (!me) return;
    const open = (user: SocialUser) => {
      setChatWith(user);
      setMessages([]);
      setExchanges([]);
      setShowExchangeForm(false);
      lastIdRef.current = 0;
      setChatError('');
    };
    const onOpen = (e: Event) => open((e as CustomEvent<SocialUser>).detail);
    window.addEventListener('wersely-open-chat', onOpen);
    try {
      const pending = sessionStorage.getItem(OPEN_CHAT_KEY);
      if (pending) {
        sessionStorage.removeItem(OPEN_CHAT_KEY);
        open(JSON.parse(pending) as SocialUser);
      }
    } catch { /* ignore malformed pending chat */ }
    return () => window.removeEventListener('wersely-open-chat', onOpen);
  }, [me]);

  const openChat = (friend: SocialUser) => {
    setChatWith(friend);
    setMessages([]);
    setExchanges([]);
    setShowExchangeForm(false);
    lastIdRef.current = 0;
    setChatError('');
  };

  const refreshExchanges = async () => {
    if (!chatWith) return;
    try {
      const data = await api<{ exchanges: Exchange[] }>(
        `/api/social/chat/${chatWith.id}/exchanges`);
      setExchanges(data.exchanges);
    } catch { /* polling will retry */ }
  };

  const requestExchange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatWith) return;
    setChatError('');
    try {
      const data = await api<{ message?: string }>(
        `/api/social/chat/${chatWith.id}/exchange`, {
          method: 'POST',
          body: JSON.stringify({ platform: exPlatform, handle: exHandle.trim(),
            terms_accepted: exTermsOk }),
        });
      setNotice(data.message || 'Exchange request sent.');
      setShowExchangeForm(false);
      setExHandle(''); setExTermsOk(false);
      await refreshExchanges();
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Exchange request failed.');
    }
  };

  const respondExchange = async (ex: Exchange, accept: boolean) => {
    setChatError('');
    try {
      const data = await api<{ message?: string }>(
        `/api/social/exchanges/${ex.id}/${accept ? 'accept' : 'decline'}`, {
          method: 'POST',
          body: accept ? JSON.stringify({ handle: acceptHandle.trim(),
            terms_accepted: acceptTermsOk }) : undefined,
        });
      setNotice(data.message || '');
      setAcceptHandle(''); setAcceptTermsOk(false);
      await refreshExchanges();
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Something went wrong.');
    }
  };

  const revokeExchange = async (ex: Exchange) => {
    try {
      const data = await api<{ message?: string }>(
        `/api/social/exchanges/${ex.id}/revoke`, { method: 'POST' });
      setNotice(data.message || '');
      await refreshExchanges();
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Revoke failed.');
    }
  };

  const pendingIncoming = exchanges.find(
    (x) => x.status === 'pending' && !x.i_am_requester);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatWith || !draft.trim()) return;
    const text = draft.trim();
    setDraft('');
    setChatError('');
    try {
      const data = await api<{ message: Message }>(`/api/social/chat/${chatWith.id}`, {
        method: 'POST', body: JSON.stringify({ body: text }),
      });
      lastIdRef.current = Math.max(lastIdRef.current, data.message.id);
      setMessages((prev) => (prev.some((m) => m.id === data.message.id) ? prev : [...prev, data.message]));
    } catch (err) {
      // Moderation blocks land here with a clear server warning.
      setChatError(err instanceof Error ? err.message : 'Message could not be sent.');
      setDraft(text);
    }
  };

  const toggleGifs = async () => {
    const next = !showGifs;
    setShowGifs(next);
    if (next && gifs.length === 0) {
      try {
        const data = await api<{ gifs: GifItem[] }>('/api/social/gifs');
        setGifs(data.gifs);
      } catch (err) {
        setChatError(err instanceof Error ? err.message : 'GIF picker could not load.');
      }
    }
  };

  const sendGif = async (gif: GifItem) => {
    if (!chatWith) return;
    setChatError('');
    try {
      const data = await api<{ message: Message }>(`/api/social/chat/${chatWith.id}`, {
        method: 'POST', body: JSON.stringify({ gif_id: gif.id }),
      });
      lastIdRef.current = Math.max(lastIdRef.current, data.message.id);
      setMessages((prev) => (prev.some((m) => m.id === data.message.id) ? prev : [...prev, data.message]));
      setShowGifs(false);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'GIF could not be sent.');
    }
  };

  const gifCategories = ['all', ...Array.from(new Set(gifs.map((g) => g.category)))];
  const visibleGifs = gifs.filter((g) =>
    (gifCategory === 'all' || g.category === gifCategory)
    && (`${g.title} ${g.category} ${g.keywords}`.toLowerCase()
      .includes(gifQuery.trim().toLowerCase())));

  if (checking) {
    return (
      <main className="mx-auto max-w-3xl px-5 py-20 text-center text-ink/55">
        <Loader2 className="mx-auto h-6 w-6 animate-spin" />
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-5xl px-4 py-7 sm:px-5">
      <p className="flex items-center gap-3 font-mono text-[11px] font-semibold uppercase tracking-[0.22em] text-ink/40">
        <span className="text-gold">Friends</span>
        <span aria-hidden className="h-px w-10 bg-ink/20" />
        Any region, one workspace
      </p>
      <h1 className="mt-2.5 font-display text-3xl font-semibold tracking-tight sm:text-4xl">
        Wersely Social
      </h1>
      <p className="mt-3 max-w-2xl text-ink/60">
        Want to socialize? Create your <strong className="text-ink">free Wersely
        Social profile</strong> — no email, no lengthy signup. Add a bio if you
        like, stay open to add friends (or hide anytime), and chat after they
        accept, with <strong className="text-ink">unlimited messages</strong>.
        PDF tools stay free without any profile; this is fully optional.
      </p>

      <div className="mt-5 flex gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/80 px-4 py-3 text-sm text-emerald-900">
        <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
        <p>
          <strong>Safe by design:</strong> offensive content, phone numbers (any region),
          emails, bank/OTP/ID details and illegal activity are detected on the server and
          blocked before delivery. Repeat violations pause chat. <strong>Messages
          disappear after 24 hours</strong> — deleted 24 hours after sending, for
          both people (screenshots can’t be recalled). Want to connect elsewhere?
          Use <strong>Exchange socials</strong> in chat — handles are shared only if both
          of you agree. Accepted friends can also make <strong>audio-only voice
          calls</strong> — peer-to-peer, never recorded or monitored by Wersely. Automated filtering isn’t perfect, so block &amp; report are always
          one tap away. <strong>Wersely cannot guarantee</strong> any user’s identity,
          behaviour or safety, on or off Wersely — you are responsible for your
          own actions and decisions when socialising (who you accept, what you
          share, any off-platform contact). Never share phone, password, OTP,
          money or address; block &amp; report if anything feels wrong. <button type="button" onClick={() => document.getElementById('community-rules')?.scrollIntoView({ behavior: 'smooth' })} className="font-semibold underline">Community Rules</button>
        </p>
      </div>

      {error && <p role="alert" className="mt-5 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{error}</p>}
      {notice && <p className="mt-5 rounded-2xl border border-accent/25 bg-accent-soft/60 px-4 py-3 text-sm font-medium text-ink/80">{notice}</p>}

      {!me ? (
        <section className="mx-auto mt-6 max-w-md rounded-2xl border border-ink/5 bg-white p-5 shadow-card">
          <p className="text-center font-display text-xl font-semibold">
            {mode === 'register' ? 'Create your free Wersely Social profile' : 'Welcome back'}
          </p>
          <p className="mt-1 text-center text-xs text-ink/50">
            {mode === 'register'
              ? 'Free forever · no email needed · takes under a minute'
              : 'Sign in to your Wersely Social profile'}
          </p>
          <div className="mt-4 grid grid-cols-2 gap-1 rounded-full border border-ink/10 bg-paper p-1" role="group" aria-label="Create free profile or sign in">
            {(['register', 'login'] as const).map((m) => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}
                className={`min-h-[44px] rounded-full text-sm font-semibold transition ${mode === m ? 'bg-ink text-paper shadow' : 'text-ink/55 hover:text-ink'}`}>
                {m === 'register' ? 'Create free profile' : 'I have a profile'}
              </button>
            ))}
          </div>
          <form onSubmit={auth} className="mt-6 space-y-4">
            <label className="block">
              <span className="text-sm font-semibold">Username</span>
              <input value={username} onChange={(e) => setUsername(e.target.value)} required
                readOnly={mode === 'register' && Boolean(lockedUsername)}
                autoComplete="username" placeholder="e.g. piyush"
                className={`mt-1.5 w-full rounded-xl border border-ink/10 px-3.5 py-2.5 text-sm outline-none focus:border-accent ${mode === 'register' && lockedUsername ? 'bg-paper font-semibold text-ink/70' : ''}`} />
              {mode === 'register' && (
                <span className="mt-1 block text-xs font-medium text-ink/55">
                  {lockedUsername
                    ? '🔒 Selected in your one-time setup — this becomes your permanent Wersely Social username.'
                    : "🔒 Choose carefully — your username is permanent and can't be changed later, so friends always recognise you."}
                </span>
              )}
            </label>
            <label className="block">
              <span className="text-sm font-semibold">Password</span>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                placeholder={mode === 'register' ? 'At least 8 characters' : 'Your password'}
                className="mt-1.5 w-full rounded-xl border border-ink/10 px-3.5 py-2.5 text-sm outline-none focus:border-accent" />
              {mode === 'register' && (
                <span className="mt-1 block text-xs text-ink/45">
                  Just to keep your profile safe — no email, nothing else asked.
                </span>
              )}
            </label>
            {mode === 'register' && (
              <label className="block">
                <span className="text-sm font-semibold">Bio <span className="font-normal text-ink/45">(optional)</span></span>
                <textarea value={bio} onChange={(e) => setBio(e.target.value.slice(0, 160))}
                  rows={2} maxLength={160}
                  placeholder="e.g. PDF nerd, chai lover, merging my way through Mondays ☕"
                  className="mt-1.5 w-full resize-none rounded-xl border border-ink/10 px-3.5 py-2.5 text-sm outline-none focus:border-accent" />
                <span className="mt-1 flex justify-between text-xs text-ink/45">
                  <span>Public if you’re open to friends. No phone, email, links or handles.</span>
                  <span>{bio.length}/160</span>
                </span>
              </label>
            )}
            {mode === 'register' && setupDone && (
              <p className="rounded-xl bg-paper px-3.5 py-2.5 text-xs text-ink/55">
                ✓ Using your one-time setup choices (gender, vibe, open to
                friends) — we won't ask again. Edit them anytime in your
                profile after creating it.
              </p>
            )}
            {mode === 'register' && !setupDone && (
              <div className="space-y-2.5 rounded-xl bg-paper px-3.5 py-3">
                <label className="flex items-start gap-2.5 text-sm">
                  <input type="checkbox" checked={openToFriends}
                    onChange={(e) => setOpenToFriends(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-[#b45309]" />
                  <span>
                    <strong>Open to add friends</strong>
                    <span className="block text-xs text-ink/55">
                      People can discover your profile and send requests. Turn it
                      off anytime — you’ll be hidden and new requests stop.
                    </span>
                  </span>
                </label>
                <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs font-medium text-ink/65">
                  <label className="inline-flex items-center gap-1.5">
                    <input type="checkbox" checked={showRank}
                      onChange={(e) => setShowRank(e.target.checked)}
                      className="h-4 w-4 accent-[#b45309]" /> Show my rank
                  </label>
                </div>
              </div>
            )}
            {mode === 'register' && !setupDone && (
              <label className="block">
                <span className="text-sm font-semibold">Gender <span className="font-normal text-ink/45">(optional)</span></span>
                <select value={gender} onChange={(e) => setGenderChoice(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-ink/10 bg-white px-3.5 py-2.5 text-sm outline-none focus:border-accent">
                  <option value="">Prefer not to choose</option>
                  {GENDER_OPTIONS.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
                </select>
                <span className="mt-1 block text-xs text-ink/45">
                  Private by default: never shown to other users (only your DP sticker
                  shows), used only to choose your anime character reward pool and starter DP — never
                  for ads, pricing or access. Every sticker stays available to
                  everyone; stored only if you choose it, changeable/deletable anytime.
                </span>
              </label>
            )}
            {mode === 'register' && (
              <label className="flex items-start gap-2.5 rounded-xl bg-paper px-3.5 py-3 text-xs leading-relaxed text-ink/70">
                <input type="checkbox" checked={termsOk} required
                  onChange={(e) => setTermsOk(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[#b45309]" />
                <span>
                  I agree to the{' '}
                  <button type="button" onClick={() => document.getElementById('community-rules')?.scrollIntoView({ behavior: 'smooth' })} className="font-semibold underline">
                    Community Rules, Terms &amp; Conditions and Privacy note</button>{' '}
                  below. I understand phone numbers and personal/financial/ID
                  details are not allowed in chat, offensive or illegal content
                  is blocked, messages disappear after 24 hours, and my account
                  can be muted or banned for violations.
                  I also understand Wersely provides safety tools but cannot
                  guarantee any user’s identity, behaviour or safety on or off
                  Wersely, and I am responsible for my own actions and decisions
                  when socialising.
                </span>
              </label>
            )}
            <button type="submit" disabled={busy || (mode === 'register' && !termsOk)}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-ink py-3 font-semibold text-paper transition hover:bg-accent active:scale-[0.99] disabled:opacity-60">
              {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Users className="h-5 w-5" />}
              {mode === 'register' ? 'Create my free profile' : 'Sign in'}
            </button>
          </form>
          <p className="mt-4 text-center text-xs text-ink/45">
            Your sticker DP from the homepage comes with you. <span className="emoji-float inline-block" aria-hidden>🎴</span>
          </p>
          <p className="mt-3 text-center">
            <button type="button" onClick={() => setShowReset(true)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-ink/50 transition hover:text-red-600">
              <RotateCcw className="h-3.5 w-3.5" /> Reset this device
            </button>
          </p>
        </section>
      ) : (
        <div className="mt-6 grid gap-4 lg:grid-cols-[0.95fr_1.05fr]">
          <div className="space-y-4">
            <section className="rounded-2xl border border-ink/5 bg-white p-4 shadow-card">
              <div className="flex items-center gap-3">
                <UserAvatar user={me} size="h-12 w-12" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-display text-xl font-semibold">{me.username}</p>
                  <p className="text-xs text-ink/50">
                    🔒 Username is permanent · unlimited messages · everything
                    else below is editable
                  </p>
                </div>
                <button type="button" onClick={logout} className={btnLight}>Sign out</button>
              </div>
              <label className="mt-4 flex flex-wrap items-center gap-2 text-xs font-semibold text-ink/55">
                <span className="emoji-float inline-block" aria-hidden>🎴</span>
                Gender (optional, private — chooses your character pool &amp; starter DP)
                <select
                  value={me.gender || ''}
                  aria-label="Gender (optional)"
                  onChange={async (e) => {
                    const value = e.target.value;
                    setGender((value || null) as Gender | null);
                    try {
                      const data = await api<{ user: SocialUser }>('/api/social/me', {
                        method: 'PATCH',
                        body: JSON.stringify({ gender: value,
                          dp_sticker: loadProfile().dpStickerId }),
                      });
                      setMe(data.user);
                      setNotice(value
                        ? 'Saved — future character rewards now come from your pool; earned characters are kept.'
                        : 'Gender cleared. Your DP stays as it is.');
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Could not save.');
                    }
                  }}
                  className="min-h-[36px] rounded-full border border-ink/15 bg-white px-2.5 py-1 text-xs font-semibold text-ink outline-none focus:border-accent"
                >
                  <option value="">Prefer not to choose</option>
                  {GENDER_OPTIONS.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
                </select>
              </label>
              <div className="mt-4 rounded-2xl bg-paper px-3.5 py-3">
                <label className="flex items-start gap-2.5 text-sm">
                  <input type="checkbox" checked={me.open_to_friends !== false}
                    onChange={(e) => saveProfilePatch(
                      { open_to_friends: e.target.checked },
                      e.target.checked
                        ? 'You’re open to add friends — people can discover you below.'
                        : 'You’re hidden now. New requests are stopped; existing friends and chat are unaffected.')}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-[#b45309]" />
                  <span>
                    <strong>Open to add friends</strong>
                    <span className="block text-xs text-ink/55">
                      {me.open_to_friends !== false
                        ? 'Your profile is discoverable in People below.'
                        : 'Hidden from People and search; new requests are politely blocked.'}
                    </span>
                  </span>
                </label>
                <label className="mt-3 block">
                  <span className="text-xs font-semibold text-ink/60">Bio (optional, public while open)</span>
                  <textarea value={bioDraft} rows={2} maxLength={160}
                    onChange={(e) => setBioDraft(e.target.value.slice(0, 160))}
                    placeholder="A line about you — no phone, email, links or handles"
                    className="mt-1 w-full resize-none rounded-xl border border-ink/10 bg-white px-3 py-2 text-sm outline-none focus:border-accent" />
                </label>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs font-medium text-ink/65">
                  <span className="text-ink/40">{bioDraft.length}/160</span>
                  <label className="inline-flex items-center gap-1.5">
                    <input type="checkbox" checked={me.show_rank !== false}
                      onChange={(e) => saveProfilePatch(
                        { show_rank: e.target.checked,
                          rank_label: rankFor(loadProfile().merges).name },
                        'Rank visibility saved.')}
                      className="h-4 w-4 accent-[#b45309]" /> Show rank
                  </label>
                  <button type="button"
                    disabled={bioDraft.trim() === (me.bio || '')}
                    onClick={() => saveProfilePatch({ bio: bioDraft.trim() }, 'Bio saved.')}
                    className={`${btnDark} ml-auto disabled:opacity-40`}>
                    Save bio
                  </button>
                </div>
              </div>
              <div className="mt-4 rounded-2xl bg-paper px-3.5 py-3" aria-label="Message alerts and voice calls">
                <p className="flex items-center gap-1.5 text-sm font-semibold">
                  <Bell className="h-4 w-4 text-accent" /> Message alerts &amp; voice calls
                </p>
                <p className="mt-1 text-xs leading-relaxed text-ink/55">
                  A popup appears on any Wersely page when a friend messages
                  you — tap it to open the chat. Voice calls are audio-only,
                  friends-only and peer-to-peer; Wersely never records them.
                </p>
                <div className="mt-2.5 space-y-2 text-sm">
                  <label className="flex items-start gap-2.5">
                    <input type="checkbox" checked={alertPrefs.sound}
                      onChange={(e) => {
                        const next = { ...alertPrefs, sound: e.target.checked };
                        setAlertPrefs(next); saveAlertPrefs(next);
                        if (next.sound) playChime();
                      }}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-[#b45309]" />
                    <span><Volume2 className="mr-1 inline h-3.5 w-3.5" aria-hidden />
                      Gentle sound for new messages &amp; incoming calls</span>
                  </label>
                  <label className="flex items-start gap-2.5">
                    <input type="checkbox" checked={alertPrefs.hidePreview}
                      onChange={(e) => {
                        const next = { ...alertPrefs, hidePreview: e.target.checked };
                        setAlertPrefs(next); saveAlertPrefs(next);
                      }}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-[#b45309]" />
                    <span>Hide message preview text in popups &amp; notifications
                      <span className="block text-xs text-ink/55">
                        Shows only “New message” — safer on shared screens.
                      </span>
                    </span>
                  </label>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {notifPerm === 'granted' ? (
                    <span className="text-xs font-semibold text-emerald-700">
                      ✓ Browser notifications on (while a Wersely tab is open)
                    </span>
                  ) : notifPerm === 'denied' ? (
                    <span className="text-xs font-medium text-ink/55">
                      Browser notifications are blocked in your browser settings —
                      in-app popups still work.
                    </span>
                  ) : notifPerm === 'unsupported' ? (
                    <span className="text-xs font-medium text-ink/55">
                      This browser doesn’t support notifications — in-app popups still work.
                    </span>
                  ) : (
                    <button type="button" className={btnLight}
                      onClick={async () => {
                        try {
                          const perm = await Notification.requestPermission();
                          setNotifPerm(perm);
                          if (perm === 'granted') {
                            setNotice('Browser notifications on — you’ll be alerted when a friend messages you and this tab isn’t focused.');
                          }
                        } catch { setNotifPerm('denied'); }
                      }}>
                      <Bell className="h-3.5 w-3.5" /> Enable browser notifications
                    </button>
                  )}
                </div>
              </div>
              <form className="mt-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); search(); }}>
                <label className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink/35" />
                  <input value={query} onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search username, any region…"
                    aria-label="Search username"
                    className="w-full rounded-full border border-ink/10 py-2.5 pl-10 pr-4 text-sm outline-none focus:border-accent" />
                </label>
                <button type="submit" className={btnDark}>Search</button>
              </form>
              {results.length > 0 && (
                <ul className="mt-4 space-y-2">
                  {results.map((u) => (
                    <UserRow key={u.id} user={u}>
                      {u.relationship === 'friends' && (
                        <button type="button" className={btnDark} onClick={() => openChat(u)}>
                          <MessageCircle className="h-3.5 w-3.5" /> Chat
                        </button>
                      )}
                      {u.relationship === 'none' && (
                        <button type="button" className={btnDark}
                          onClick={() => act(() => api('/api/social/friends/request', {
                            method: 'POST', body: JSON.stringify({ user_id: u.id }),
                          }))}>
                          <UserPlus className="h-3.5 w-3.5" /> Add friend
                        </button>
                      )}
                      {u.relationship === 'request_sent' && <span className="text-xs font-semibold text-ink/45">Request sent ✓</span>}
                      {u.relationship === 'request_received' && <span className="text-xs font-semibold text-accent">Sent you a request ↓</span>}
                      {u.relationship === 'blocked' && <span className="text-xs font-semibold text-ink/45">Blocked</span>}
                    </UserRow>
                  ))}
                </ul>
              )}
            </section>

            <section aria-label="Account danger zone"
              className="rounded-2xl border border-red-200 bg-red-50/60 p-4">
              <h2 className="font-display text-lg font-semibold text-red-800">
                <span className="emoji-pulse inline-block" aria-hidden>⚠️</span>{' '}
                Your data, your choice
              </h2>
              <p className="mt-1.5 text-sm leading-relaxed text-red-900/70">
                Delete your account and everything with it, or just reset this
                device. Deleting is permanent — if you come back, you create
                your social profile and one-time setup again, like new.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button"
                  onClick={() => { setDeleteError(''); setDeletePassword(''); setDeleteConfirm(false); setShowDelete(true); }}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-red-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-red-700 active:scale-95">
                  <Trash2 className="h-3.5 w-3.5" /> Delete my account &amp; all data
                </button>
                <button type="button" onClick={() => setShowReset(true)}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-red-300 bg-white px-4 py-2 text-xs font-semibold text-red-700 transition hover:border-red-500 active:scale-95">
                  <RotateCcw className="h-3.5 w-3.5" /> Reset this device
                </button>
              </div>
            </section>

            <section aria-label="People open to add friends">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-xl font-semibold">
                  <span className="emoji-bounce inline-block" aria-hidden>👋</span>{' '}
                  People open to friends{peopleTotal ? ` (${peopleTotal})` : ''}
                </h2>
                <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); refreshPeople(peopleQuery); }}>
                  <input value={peopleQuery} onChange={(e) => setPeopleQuery(e.target.value)}
                    placeholder="Search people or bios…" aria-label="Search people"
                    className="w-44 rounded-full border border-ink/10 bg-white px-3.5 py-2 text-sm outline-none focus:border-accent" />
                  <button type="submit" className={btnLight}>Search</button>
                </form>
              </div>
              {people.length === 0 ? (
                <p className="mt-3 rounded-2xl border border-dashed border-ink/15 bg-white/70 px-4 py-4 text-sm text-ink/55">
                  Nobody new here right now — check back soon, or invite a friend to Wersely.
                </p>
              ) : (
                <>
                  <ul className="mt-3 space-y-2">
                    {people.map((u) => (
                      <UserRow key={u.id} user={u}>
                        <button type="button" className={btnDark}
                          onClick={() => act(() => api('/api/social/friends/request', {
                            method: 'POST', body: JSON.stringify({ user_id: u.id }),
                          }))}>
                          <UserPlus className="h-3.5 w-3.5" /> Add friend
                        </button>
                      </UserRow>
                    ))}
                  </ul>
                  {people.length < peopleTotal && (
                    <button type="button" className={`${btnLight} mt-3`}
                      onClick={() => refreshPeople(peopleQuery, people.length)}>
                      Show more people
                    </button>
                  )}
                </>
              )}
            </section>

            {incoming.length > 0 && (
              <section aria-label="Incoming friend requests">
                <h2 className="font-display text-xl font-semibold">Friend requests ({incoming.length})</h2>
                <ul className="mt-3 space-y-2">
                  {incoming.map((u) => (
                    <UserRow key={u.id} user={u}>
                      <button type="button" className={btnDark}
                        onClick={() => act(() => api(`/api/social/friends/${u.friendship_id}/accept`, { method: 'POST' }))}>
                        <Check className="h-3.5 w-3.5" /> Accept
                      </button>
                      <button type="button" className={btnLight}
                        onClick={() => act(() => api(`/api/social/friends/${u.friendship_id}/decline`, { method: 'POST' }))}>
                        <X className="h-3.5 w-3.5" /> Decline
                      </button>
                    </UserRow>
                  ))}
                </ul>
              </section>
            )}

            <section aria-label="Your friends">
              <h2 className="font-display text-xl font-semibold">Friends ({friends.length})</h2>
              {friends.length === 0 ? (
                <p className="mt-3 rounded-2xl border border-dashed border-ink/15 bg-white/70 px-4 py-5 text-sm text-ink/55">
                  No friends yet — search a username above and send a request.
                  Chat opens once they accept. <span className="emoji-bounce inline-block" aria-hidden>💬</span>
                </p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {friends.map((u) => (
                    <UserRow key={u.id} user={u}>
                      <button type="button" className={btnDark} onClick={() => openChat(u)}>
                        <MessageCircle className="h-3.5 w-3.5" /> Chat
                      </button>
                      <button type="button" className={btnLight} title="Report"
                        onClick={() => act(() => api('/api/social/report', {
                          method: 'POST',
                          body: JSON.stringify({ user_id: u.id, reason: 'Reported from friends list' }),
                        }))}>
                        <Flag className="h-3.5 w-3.5" />
                      </button>
                      <button type="button" className={btnLight} title="Block"
                        onClick={() => act(async () => {
                          const r = await api<{ message?: string }>(`/api/social/friends/${u.id}/block`, { method: 'POST' });
                          if (chatWith?.id === u.id) setChatWith(null);
                          return { ...r, message: `${u.username} blocked.` };
                        })}>
                        <Ban className="h-3.5 w-3.5" />
                      </button>
                    </UserRow>
                  ))}
                </ul>
              )}
              {outgoing.length > 0 && (
                <p className="mt-3 text-xs text-ink/50">
                  Waiting to accept: {outgoing.map((u) => u.username).join(', ')}
                </p>
              )}
              {blocked.length > 0 && (
                <div className="mt-4">
                  <h3 className="text-sm font-semibold text-ink/60">Blocked</h3>
                  <ul className="mt-2 space-y-2">
                    {blocked.map((u) => (
                      <UserRow key={u.id} user={u}>
                        <button type="button" className={btnLight}
                          onClick={() => act(() => api(`/api/social/friends/${u.id}/unblock`, { method: 'POST' }))}>
                          Unblock
                        </button>
                      </UserRow>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          </div>

          <section aria-label="Chat" className="wersely-chat flex min-h-[480px] flex-col overflow-hidden rounded-3xl border border-ink/5 bg-white shadow-card lg:sticky lg:top-24 lg:max-h-[calc(100dvh-8rem)]">
            {chatWith ? (
              <>
                <header className="flex items-center gap-3 border-b border-ink/5 px-5 py-4">
                  <UserAvatar user={chatWith} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{chatWith.username}</p>
                    <p className="text-xs text-ink/50">Unlimited messages · disappear after 24 hours · voice calls friends-only</p>
                    <p className="text-[11px] text-ink/40">🛡️ Screenshot shield on — best-effort only: a browser can’t fully block screenshots, and the other person could photograph their screen.</p>
                  </div>
                  <button type="button" className={btnDark}
                    aria-label={`Voice call ${chatWith.username}`}
                    title="Audio-only voice call (friends-only, never recorded)"
                    onClick={() => window.dispatchEvent(
                      new CustomEvent('wersely-start-call', { detail: chatWith }))}>
                    <Phone className="h-3.5 w-3.5" /> Voice call
                  </button>
                  <button type="button" className={btnLight}
                    onClick={() => setShowExchangeForm((v) => !v)}>
                    <span className="emoji-bounce inline-block" aria-hidden>🔗</span> Exchange socials
                  </button>
                  <button type="button" aria-label="Close chat" onClick={() => setChatWith(null)}
                    className="grid min-h-[44px] min-w-[44px] place-items-center rounded-full text-ink/45 hover:text-ink">
                    <X className="h-4 w-4" />
                  </button>
                </header>
                {showExchangeForm && (
                  <form onSubmit={requestExchange}
                    className="space-y-3 border-b border-ink/5 bg-accent-soft/40 px-5 py-4">
                    <p className="text-sm font-semibold">
                      <span className="emoji-bounce inline-block" aria-hidden>🤝</span>{' '}
                      Exchange socials with {chatWith.username}
                    </p>
                    <p className="text-xs leading-relaxed text-ink/60">
                      Pick a platform and enter your handle. {chatWith.username} gets a
                      consent popup — handles are revealed <strong>only if you both accept</strong>.
                      Phone numbers are never allowed, here or in chat.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <select value={exPlatform} onChange={(e) => setExPlatform(e.target.value)}
                        aria-label="Platform"
                        className="min-h-[44px] rounded-full border border-ink/10 bg-white px-3.5 py-2 text-sm outline-none focus:border-accent">
                        {EXCHANGE_PLATFORMS.map((pl) => <option key={pl} value={pl}>{pl}</option>)}
                      </select>
                      <input value={exHandle} onChange={(e) => setExHandle(e.target.value)}
                        required maxLength={40} placeholder="your.handle"
                        aria-label="Your handle"
                        className="min-h-[44px] min-w-0 flex-1 rounded-full border border-ink/10 bg-white px-4 py-2 text-sm outline-none focus:border-accent" />
                    </div>
                    <label className="flex items-start gap-2.5 text-xs leading-relaxed text-ink/70">
                      <input type="checkbox" checked={exTermsOk} required
                        onChange={(e) => setExTermsOk(e.target.checked)}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-[#b45309]" />
                      <span>
                        I understand sharing is my choice and responsibility, Wersely
                        doesn’t verify identity and cannot guarantee the other
                        person’s behaviour or safety on or off Wersely, and I’ll
                        never share phone, password, OTP, money or address. See{' '}
                        <button type="button" onClick={() => document.getElementById('community-rules')?.scrollIntoView({ behavior: 'smooth' })} className="font-semibold underline">Terms &amp; Conditions</button>.
                      </span>
                    </label>
                    <button type="submit" disabled={!exTermsOk || !exHandle.trim()} className={btnDark}>
                      Send exchange request
                    </button>
                  </form>
                )}
                {exchanges.filter((x) => x.status === 'accepted').map((x) => (
                  <div key={x.id}
                    className="flex flex-wrap items-center gap-2 border-b border-emerald-100 bg-emerald-50/80 px-5 py-3 text-sm">
                    <span className="emoji-bounce inline-block" aria-hidden>🎉</span>
                    <span>
                      <strong>{x.platform}</strong> exchanged — you:{' '}
                      <strong>@{x.my_handle}</strong> · {chatWith.username}:{' '}
                      <strong>@{x.their_handle}</strong>
                    </span>
                    <button type="button" className={`${btnLight} ml-auto`}
                      onClick={() => revokeExchange(x)}>
                      Revoke / hide
                    </button>
                  </div>
                ))}
                {exchanges.some((x) => x.status === 'pending' && x.i_am_requester) && (
                  <p className="border-b border-ink/5 bg-paper px-5 py-2.5 text-xs text-ink/55">
                    <span className="emoji-pulse inline-block" aria-hidden>⏳</span>{' '}
                    Exchange request sent — handles stay hidden unless {chatWith.username} accepts too.
                  </p>
                )}
                <div className="relative flex min-h-0 flex-1 flex-col">
                <div ref={scrollRef}
                  className="chat-shield-list min-h-0 flex-1 space-y-2.5 overflow-y-auto bg-paper/60 px-5 py-4"
                  onCopy={(e) => e.preventDefault()}
                  onCut={(e) => e.preventDefault()}
                  onContextMenu={(e) => e.preventDefault()}
                  onDragStart={(e) => e.preventDefault()}>
                  <div aria-hidden className="chat-watermark">
                    {Array.from({ length: 14 }).map((_, i) => (
                      <span key={i}>@{me.username} · {new Date().toLocaleDateString()}</span>
                    ))}
                  </div>
                  <div aria-hidden={chatShielded}
                    className={chatShielded ? 'chat-shield-blurred' : undefined}>
                  {messages.length === 0 && (
                    <p className="py-10 text-center text-sm text-ink/45">
                      Say hello to {chatWith.username} 👋<br />
                      <span className="text-xs">Messages disappear after 24 hours. Text + built-in GIFs only — no attachments. Offensive content and phone/personal details are blocked automatically.</span>
                    </p>
                  )}
                  {messages.map((m) => {
                    const mine = m.sender_id === me.id;
                    return (
                      <div key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                        <div className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed shadow-card ${
                          mine ? 'rounded-br-md bg-ink text-paper' : 'rounded-bl-md bg-white text-ink'}`}>
                          {m.kind === 'gif' && m.gif ? (
                            <img src={m.gif.url} alt={`${m.gif.title} GIF`}
                              title={m.gif.title} loading="lazy" draggable={false}
                              className="w-52 max-w-full rounded-xl" />
                          ) : (
                            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{m.body}</p>
                          )}
                          <p className={`mt-1 text-right text-[10px] ${mine ? 'text-paper/50' : 'text-ink/35'}`}>
                            {new Date(m.created_at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                  </div>
                </div>
                {chatShielded && (
                  <div role="status" aria-label="Chat hidden by screenshot shield"
                    className="absolute inset-0 z-10 grid place-items-center bg-paper px-8 text-center">
                    <div>
                      <p className="text-4xl" aria-hidden>🛡️</p>
                      <p className="mt-2 font-display text-xl font-semibold">Chat hidden</p>
                      <p className="mt-1 text-xs leading-relaxed text-ink/50">
                        Screenshot shield is on. Come back to this tab to keep
                        chatting. Protection is best-effort — a browser can’t
                        fully block screenshots.
                      </p>
                    </div>
                  </div>
                )}
                </div>
                {chatError && (
                  <p role="alert" className="border-t border-red-100 bg-red-50 px-5 py-3 text-sm font-medium text-red-700">
                    {chatError}
                  </p>
                )}
                {showGifs && (
                  <div className="border-t border-ink/5 bg-white px-4 py-3" aria-label="GIF picker">
                    <div className="flex flex-wrap items-center gap-2">
                      <input value={gifQuery} onChange={(e) => setGifQuery(e.target.value)}
                        placeholder="Search GIFs…" aria-label="Search GIFs"
                        className="min-h-[44px] min-w-0 flex-1 rounded-full border border-ink/10 px-4 py-2 text-sm outline-none focus:border-accent" />
                      {gifCategories.map((c) => (
                        <button key={c} type="button" onClick={() => setGifCategory(c)}
                          aria-pressed={gifCategory === c}
                          className={`${btn} ${gifCategory === c ? 'bg-ink text-paper' : 'border border-ink/15 bg-white hover:border-accent'}`}>
                          {c}
                        </button>
                      ))}
                    </div>
                    <div className="mt-3 grid max-h-72 grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
                      {visibleGifs.map((g) => (
                        <button key={g.id} type="button" onClick={() => sendGif(g)}
                          aria-label={`Send GIF: ${g.title}`} title={g.title}
                          className="overflow-hidden rounded-xl border border-ink/5 transition hover:scale-[1.03] focus:outline-none focus:ring-2 focus:ring-accent">
                          <img src={g.url} alt="" loading="lazy" className="aspect-[4/3] w-full object-cover" />
                          <span className="block truncate px-2 py-1 text-left text-[11px] font-medium text-ink/60">{g.emoji} {g.title}</span>
                        </button>
                      ))}
                      {visibleGifs.length === 0 && (
                        <p className="col-span-full py-6 text-center text-sm text-ink/45">
                          {gifs.length === 0 ? 'Loading GIFs…' : 'No GIFs match — try another search.'}
                        </p>
                      )}
                    </div>
                    <p className="mt-2 text-[11px] text-ink/45">
                      Original Wersely GIFs only. Attachments, photos, files and
                      outside GIF links can’t be shared in chat.
                    </p>
                  </div>
                )}
                <form onSubmit={send} className="flex gap-2 border-t border-ink/5 px-4 py-3"
                  style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom, 0px))' }}>
                  <button type="button" onClick={toggleGifs} aria-expanded={showGifs}
                    aria-label="Open GIF picker"
                    className="inline-flex min-h-[44px] shrink-0 items-center rounded-full border border-ink/15 bg-white px-3.5 py-2.5 text-xs font-bold tracking-wide transition hover:border-accent hover:text-accent active:scale-95">
                    GIF
                  </button>
                  <input value={draft} onChange={(e) => setDraft(e.target.value)}
                    placeholder={`Message ${chatWith.username}…`} maxLength={2000}
                    aria-label={`Message ${chatWith.username}`}
                    className="min-w-0 flex-1 rounded-full border border-ink/10 px-4 py-2.5 text-sm outline-none focus:border-accent" />
                  <button type="submit" disabled={!draft.trim()}
                    className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full bg-ink px-4 py-2.5 text-sm font-semibold text-paper transition hover:bg-accent active:scale-95 disabled:opacity-50">
                    <Send className="h-4 w-4" /> Send
                  </button>
                </form>
              </>
            ) : (
              <div className="grid flex-1 place-items-center px-8 py-16 text-center">
                <div>
                  <MessageCircle className="mx-auto h-10 w-10 text-accent" />
                  <p className="mt-4 font-display text-2xl font-semibold">Pick a friend to chat</p>
                  <p className="mt-2 text-sm text-ink/55">
                    Unlimited messages, every day — and messages disappear after
                    24 hours. Chat opens after they accept your request.
                  </p>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    
      {showDelete && me && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-ink/60 p-5 backdrop-blur-sm"
          role="dialog" aria-modal="true" aria-label="Delete my account and all data">
          <form onSubmit={deleteAccount}
            className="celebration-pop w-full max-w-md rounded-3xl bg-[#FAF6EF] p-7 shadow-lift">
            <p className="text-center text-5xl" aria-hidden>
              <span className="emoji-pulse inline-block">🗑️</span>
            </p>
            <h2 className="mt-3 text-center font-display text-2xl font-semibold tracking-tight">
              Delete @{me.username} forever?
            </h2>
            <p className="mt-2 text-center text-sm leading-relaxed text-ink/65">
              This is <strong className="text-ink">permanent and cannot be undone</strong>.
              Deleted immediately:
            </p>
            <ul className="mt-4 space-y-1.5 rounded-2xl bg-white px-4 py-3 text-xs leading-relaxed text-ink/65">
              <li>👤 Your account, bio, DP, gender choice and open-to-friends listing</li>
              <li>👥 Friends, friend requests and blocks — friends will no longer see you</li>
              <li>💬 All chat messages, sent and received</li>
              <li>🔗 Consent exchanges and shared-handle records</li>
              <li>🚩 Reports involving your account, strikes and moderation history</li>
              <li>🎴 This browser’s local profile, stickers/rank, wallpaper and recent tools</li>
            </ul>
            <p className="mt-3 text-xs leading-relaxed text-ink/55">
              Your username becomes available again. If you return, you create
              your social profile and one-time setup again, like a new person —
              talks and friends start from zero. Anything others already saw
              (screenshots, handles already exchanged) can’t be recalled.
            </p>
            <label className="mt-4 block">
              <span className="text-sm font-semibold">Enter your password to confirm</span>
              <input type="password" value={deletePassword} required
                onChange={(e) => setDeletePassword(e.target.value)}
                autoComplete="current-password" placeholder="Your password"
                className="mt-1.5 w-full rounded-xl border border-ink/10 bg-white px-3.5 py-2.5 text-sm outline-none focus:border-red-500" />
            </label>
            <label className="mt-3 flex items-start gap-2.5 text-xs leading-relaxed text-ink/70">
              <input type="checkbox" checked={deleteConfirm}
                onChange={(e) => setDeleteConfirm(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-red-600" />
              <span>I understand my account and all its data will be permanently
                deleted and cannot be recovered.</span>
            </label>
            {deleteError && (
              <p role="alert" className="mt-3 rounded-xl bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-700">
                {deleteError}
              </p>
            )}
            <div className="mt-5 flex gap-2">
              <button type="submit"
                disabled={!deleteConfirm || !deletePassword || deleting}
                className="flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-full bg-red-600 py-2.5 text-sm font-semibold text-white transition hover:bg-red-700 active:scale-95 disabled:opacity-50">
                {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                Delete forever
              </button>
              <button type="button" disabled={deleting}
                onClick={() => setShowDelete(false)}
                className="min-h-[44px] flex-1 rounded-full border border-ink/15 bg-white py-2.5 text-sm font-semibold transition hover:border-ink/40 active:scale-95 disabled:opacity-50">
                Keep my account
              </button>
            </div>
          </form>
        </div>
      )}

      {showReset && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-ink/60 p-5 backdrop-blur-sm"
          role="dialog" aria-modal="true" aria-label="Reset this device">
          <div className="celebration-pop w-full max-w-md rounded-3xl bg-[#FAF6EF] p-7 shadow-lift">
            <p className="text-center text-5xl" aria-hidden>
              <span className="emoji-bounce inline-block">🧹</span>
            </p>
            <h2 className="mt-3 text-center font-display text-2xl font-semibold tracking-tight">
              Reset this device?
            </h2>
            <p className="mt-2 text-center text-sm leading-relaxed text-ink/65">
              Clears this browser’s local profile and one-time setup,
              stickers/rank, wallpaper, recent tools and saved sign-in.
              Your next visit starts with a fresh setup.
            </p>
            <p className="mt-3 rounded-2xl bg-white px-4 py-3 text-xs leading-relaxed text-ink/65">
              ✅ Your Wersely Social account, friends and chats are{' '}
              <strong className="text-ink">not</strong> deleted — sign in again
              anytime to get them back. To erase the account itself, use
              “Delete my account &amp; all data”.
            </p>
            <div className="mt-5 flex gap-2">
              <button type="button" onClick={resetDevice}
                className="flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-full bg-ink py-2.5 text-sm font-semibold text-paper transition hover:bg-accent active:scale-95">
                <RotateCcw className="h-4 w-4" /> Reset device
              </button>
              <button type="button" onClick={() => setShowReset(false)}
                className="min-h-[44px] flex-1 rounded-full border border-ink/15 bg-white py-2.5 text-sm font-semibold transition hover:border-ink/40 active:scale-95">
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingIncoming && chatWith && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-ink/60 p-5 backdrop-blur-sm"
          role="dialog" aria-modal="true" aria-label="Social exchange consent">
          <div className="celebration-pop w-full max-w-md rounded-3xl bg-[#FAF6EF] p-7 shadow-lift">
            <p className="text-center text-5xl" aria-hidden>
              <span className="emoji-bounce inline-block">🤝</span>
            </p>
            <h2 className="mt-3 text-center font-display text-2xl font-semibold tracking-tight">
              Exchange {pendingIncoming.platform} handles?
            </h2>
            <p className="mt-2 text-center text-sm leading-relaxed text-ink/65">
              <strong className="text-ink">{chatWith.username}</strong> wants to exchange{' '}
              {pendingIncoming.platform} handles with you. If you accept and add yours,
              you’ll each see the other’s handle. If you decline, nothing is shared.
            </p>
            <ul className="mt-4 space-y-1.5 rounded-2xl bg-white px-4 py-3 text-xs leading-relaxed text-ink/65">
              <li>✅ Only accept if you’re comfortable — it’s fully your choice.</li>
              <li>🚫 Never share phone numbers, passwords, OTPs, money or your address.</li>
              <li>🪪 Wersely doesn’t verify anyone’s identity or handle, and cannot
                guarantee their behaviour or safety on or off Wersely.</li>
              <li>🧭 You are responsible for your own decisions when socialising —
                who you accept, what you share, and any off-platform contact.</li>
              <li>🛡️ You can decline, revoke later, block or report anytime.</li>
              <li>📜 Sharing is your responsibility under our{' '}
                <button type="button" onClick={() => document.getElementById('community-rules')?.scrollIntoView({ behavior: 'smooth' })} className="font-semibold underline">Terms &amp; Conditions</button>.</li>
            </ul>
            <label className="mt-4 block">
              <span className="text-sm font-semibold">Your {pendingIncoming.platform} handle</span>
              <input value={acceptHandle} onChange={(e) => setAcceptHandle(e.target.value)}
                maxLength={40} placeholder="your.handle"
                className="mt-1.5 w-full rounded-xl border border-ink/10 bg-white px-3.5 py-2.5 text-sm outline-none focus:border-accent" />
            </label>
            <label className="mt-3 flex items-start gap-2.5 text-xs leading-relaxed text-ink/70">
              <input type="checkbox" checked={acceptTermsOk}
                onChange={(e) => setAcceptTermsOk(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-[#b45309]" />
              <span>I understand and agree to the exchange safety terms above, and that socialising decisions are my responsibility.</span>
            </label>
            {chatError && <p role="alert" className="mt-3 rounded-xl bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-700">{chatError}</p>}
            <div className="mt-5 flex gap-2">
              <button type="button"
                disabled={!acceptTermsOk || !acceptHandle.trim()}
                onClick={() => respondExchange(pendingIncoming, true)}
                className="min-h-[44px] flex-1 rounded-full bg-ink py-2.5 text-sm font-semibold text-paper transition hover:bg-accent active:scale-95 disabled:opacity-50">
                Accept &amp; exchange
              </button>
              <button type="button"
                onClick={() => respondExchange(pendingIncoming, false)}
                className="min-h-[44px] flex-1 rounded-full border border-ink/15 bg-white py-2.5 text-sm font-semibold transition hover:border-ink/40 active:scale-95">
                Decline
              </button>
            </div>
          </div>
        </div>
      )}

      <RulesSection />
      <TermsSection />
      <PrivacySection />
      <CopyrightSection />
    </main>
  );
}
