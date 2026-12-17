import { useCallback, useEffect, useRef, useState } from 'react';
import { CopyrightSection, PrivacySection, RulesSection, TermsSection } from './Legal';
import {
  Ban, Bell, Check, Flag, Loader2, MessageCircle, Mic, MicOff, Phone,
  PhoneOff, RotateCcw, Search, Send, ShieldCheck, Trash2, UserPlus,
  Users, Volume2, X,
} from 'lucide-react';
import { GENDER_OPTIONS, STICKERS, loadProfile, rankFor, setGender, updateProfile, type Gender } from './personal';
import { detectRegion } from './festivals';
import StickerArt, { AnimatedDpToggle } from './StickerArt';
// Emoji data (1923 Unicode emojis) lazy-loads when a picker first
// opens, keeping the landing bundle light.
type EmojiRow = [string, string, string, number];
const EMOJI_CATEGORIES = [
  { id: 'recent', label: 'Recent', icon: '🕐' },
  { id: 'smileys', label: 'Smileys', icon: '😀' },
  { id: 'people', label: 'People', icon: '👋' },
  { id: 'animals', label: 'Animals', icon: '🐶' },
  { id: 'food', label: 'Food', icon: '🍔' },
  { id: 'activities', label: 'Activities', icon: '⚽' },
  { id: 'travel', label: 'Travel', icon: '✈️' },
  { id: 'objects', label: 'Objects', icon: '💡' },
  { id: 'symbols', label: 'Symbols', icon: '❤️' },
  { id: 'flags', label: 'Flags', icon: '🏳️' },
];
const SKIN_TONES = ['', '\u{1F3FB}', '\u{1F3FC}', '\u{1F3FD}',
  '\u{1F3FE}', '\u{1F3FF}'];
let emojiDataPromise: Promise<EmojiRow[]> | null = null;
function loadEmojiData(): Promise<EmojiRow[]> {
  emojiDataPromise = emojiDataPromise
    || import('./emojiData').then((m) => m.EMOJIS as EmojiRow[]);
  return emojiDataPromise;
}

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
  anon_questions_open?: boolean;
  show_rank?: boolean;
  rank_label?: string | null;
  gender?: string | null;
  relationship?: string;
  premium_tier?: 'premium' | 'ultra' | null;
  verified?: boolean;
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
  reactions?: Reaction[];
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

export function VerifiedBadge({ tier }: { tier?: string | null }) {
  if (!tier) return null;
  return (
    <span title={tier === 'ultra' ? 'Wersely Ultra' : 'Wersely Premium'}
      aria-label={tier === 'ultra' ? 'Ultra verified' : 'Premium verified'}
      className={`ml-1 inline-grid h-4 w-4 shrink-0 place-items-center rounded-full align-middle text-[10px] font-bold text-white ${tier === 'ultra' ? 'bg-gradient-to-br from-amber-400 to-yellow-600' : 'bg-accent'}`}>
      ✓
    </span>
  );
}

function UserAvatar({ user, size = 'h-11 w-11' }: { user: SocialUser; size?: string }) {
  const sticker = STICKERS.find((s) => s.id === user.dp_sticker);
  const frame = user.premium_tier === 'ultra'
    ? 'ring-2 ring-amber-400 shadow-[0_0_10px_rgba(245,180,0,0.55)]'
    : user.premium_tier === 'premium'
      ? 'ring-2 ring-accent shadow-[0_0_8px_rgba(228,87,46,0.45)]'
      : 'ring-2 ring-white';
  if (sticker) {
    return (
      <span className={`inline-block shrink-0 overflow-hidden rounded-full ${frame} ${size}`} title={sticker.name}>
        <StickerArt sticker={sticker} />
      </span>
    );
  }
  return (
    <span className={`grid shrink-0 place-items-center rounded-full bg-accent font-display font-semibold text-white ${frame} ${size}`} aria-hidden>
      {(user.username[0] || 'W').toUpperCase()}
    </span>
  );
}

function UserRow({ user, children }: { user: SocialUser; children?: React.ReactNode }) {
  return (
    <li className="flex items-center gap-3 rounded-2xl border border-ink/5 bg-white px-4 py-3 shadow-card">
      <UserAvatar user={user} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold">{user.username}<VerifiedBadge tier={user.premium_tier} /></p>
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
  group?: { id: number; name: string; emoji: string };
}

interface GroupConversationEntry {
  id: number; name: string; emoji: string;
  last_message?: string | null; last_message_id?: number | null;
  last_sender_id?: number | null; last_sender_username?: string | null;
  unread_count?: number;
}

function openGroupFromAlert(groupId: number) {
  try { sessionStorage.setItem(OPEN_GROUP_KEY, String(groupId)); } catch { /* ignore */ }
  if (window.location.hash !== '#/friends') window.location.hash = '#/friends';
  window.dispatchEvent(new CustomEvent('wersely-open-group', { detail: groupId }));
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
  const [complimentToasts, setComplimentToasts] = useState<
    Array<{ id: number; text: string }>>([]);
  const [listenInvites, setListenInvites] = useState<Array<{
    id: string; host: SocialUser }>>([]);
  const complimentSeenRef = useRef<Set<number> | null>(null);
  const [call, setCall] = useState<CallState | null>(null);
  const [callNotice, setCallNotice] = useState('');
  const [now, setNow] = useState(Date.now());
  const prefsRef = useRef<AlertPrefs>(loadAlertPrefs());
  const [prefs, setPrefs] = useState<AlertPrefs>(() => loadAlertPrefs());
  const seenRef = useRef<Map<number, number> | null>(null); // friendId -> last message id
  const seenGroupRef = useRef<Map<number, number> | null>(null); // groupId -> last message id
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
  const callAttemptRef = useRef(0); // invalidates stale async call setup

  const setCallBoth = useCallback((next: CallState | null) => {
    callRef.current = next;
    setCall(next);
  }, []);

  const flashNotice = useCallback((text: string) => {
    setCallNotice(text);
    window.setTimeout(() => setCallNotice(''), 6000);
  }, []);

  const cleanupCall = useCallback((notice?: string) => {
    callAttemptRef.current += 1;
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
      setPrefs(prefsRef.current);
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
        const data = await api<{ me_id: number; conversations: ConversationEntry[];
          groups?: GroupConversationEntry[] }>(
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
        // Group message popups (same prefs: sound / hide-preview /
        // browser notification; never for own or already-open group).
        const firstGroup = seenGroupRef.current === null;
        const seenGroups = seenGroupRef.current || new Map<number, number>();
        const openGroupId = (window as unknown as { __werselyOpenGroupId?: number })
          .__werselyOpenGroupId;
        for (const grp of data.groups || []) {
          const lastId = grp.last_message_id || 0;
          const prev = seenGroups.get(grp.id) || 0;
          seenGroups.set(grp.id, Math.max(prev, lastId));
          if (firstGroup || !lastId || lastId <= prev) continue;
          if (grp.last_sender_id === data.me_id) continue;
          if (openGroupId === grp.id && !document.hidden) continue;
          const preview = prefsRef.current.hidePreview
            ? 'New group message'
            : `${grp.last_sender_username || 'Member'}: ${(grp.last_message || 'New message').slice(0, 80)}`;
          const toastId = -lastId; // group ids never clash with 1:1 ids
          setToasts((prevToasts) => {
            if (prevToasts.some((t) => t.id === toastId)) return prevToasts;
            return [...prevToasts, {
              id: toastId,
              from: { id: grp.last_sender_id || 0,
                username: `${grp.emoji} ${grp.name}`, dp_sticker: null },
              preview,
              group: { id: grp.id, name: grp.name, emoji: grp.emoji },
            }].slice(-3);
          });
          window.setTimeout(() => {
            setToasts((prevToasts) => prevToasts.filter((t) => t.id !== toastId));
          }, 7000);
          if (prefsRef.current.sound) playChime();
          if (document.hidden && 'Notification' in window
              && Notification.permission === 'granted') {
            try {
              const note = new Notification(`${grp.emoji} ${grp.name} · Wersely`, {
                body: preview,
                tag: `wersely-group-${grp.id}`,
              });
              note.onclick = () => {
                window.focus();
                openGroupFromAlert(grp.id);
                note.close();
              };
            } catch { /* notifications are best-effort */ }
          }
        }
        seenGroupRef.current = seenGroups;
      } catch { /* session may have expired; stay quiet */ }
    };
    poll();
    const id = window.setInterval(poll, 5000);
    return () => { alive = false; window.clearInterval(id); };
  }, []);

  // ---- compliment + listen-invite popups ----
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      if (!localStorage.getItem(TOKEN_KEY)) return;
      try {
        const inc = await api<{ unseen: Array<{ id: number; text: string }> }>(
          '/api/social/compliments/incoming');
        if (!alive) return;
        if (complimentSeenRef.current === null) {
          complimentSeenRef.current = new Set(inc.unseen.map((c) => c.id));
          if (inc.unseen.length) {
            setComplimentToasts(inc.unseen.slice(0, 3));
          }
        } else {
          const fresh = inc.unseen.filter(
            (c) => !complimentSeenRef.current?.has(c.id));
          fresh.forEach((c) => complimentSeenRef.current?.add(c.id));
          if (fresh.length) {
            setComplimentToasts((prev) => [...prev, ...fresh].slice(-3));
            if (prefsRef.current.sound) playChime();
          }
        }
        const inv = await api<{ invites: Array<{ id: string;
          host: SocialUser }> }>('/api/social/listen/incoming');
        if (alive) setListenInvites(inv.invites.slice(0, 2));
      } catch { /* quiet */ }
    };
    poll();
    const id = window.setInterval(poll, 6000);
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
      if (pc.connectionState === 'disconnected') {
        flashNotice('Call connection interrupted — trying to reconnect…');
      }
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
    const attempt = ++callAttemptRef.current;
    const callIdRef = { current: null as string | null };
    setCallBoth({ id: null, peer, phase: 'calling', startedAt: null, muted: false, busy: true });
    try {
      const stream = await getMic();
      if (attempt !== callAttemptRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return; // user cancelled while mic permission was pending
      }
      streamRef.current = stream;
      const pc = await makePeer(callIdRef);
      stream.getAudioTracks().forEach((t) => pc.addTrack(t, stream));
      const offer = await pc.createOffer({ offerToReceiveAudio: true });
      await pc.setLocalDescription(offer);
      const data = await api<{ call_id: string }>(`/api/social/calls/${peer.id}`, {
        method: 'POST',
        body: JSON.stringify({ sdp_offer: offer.sdp || '' }),
      });
      if (attempt !== callAttemptRef.current) {
        // Cancelled while connecting: end the just-created call too.
        void api(`/api/social/calls/${data.call_id}/end`,
          { method: 'POST' }).catch(() => {});
        return;
      }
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
              if (document.hidden && 'Notification' in window
                  && Notification.permission === 'granted') {
                try {
                  const note = new Notification(
                    `Incoming voice call · ${incoming.from.username}`, {
                      body: 'Tap to return to Wersely and answer.',
                      tag: `wersely-call-${incoming.call_id}`,
                    });
                  note.onclick = () => { window.focus(); note.close(); };
                } catch { /* best-effort */ }
              }
            }
          }
        } else if (callRef.current?.phase === 'incoming'
            && !callRef.current.busy) {
          // Not while Accept is in flight (mic prompt / answering):
          // the ring disappears server-side once answered.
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

  // Ringing loop while an incoming call waits: repeat vibration and,
  // if the sound toggle is on, a gentle ringtone. Stops the moment the
  // call is accepted, declined or stops ringing.
  useEffect(() => {
    if (call?.phase !== 'incoming' || call.busy) return;
    const ring = () => {
      try { navigator.vibrate?.([250, 120, 250]); } catch { /* unsupported */ }
      if (prefsRef.current.sound) playChime();
    };
    ring();
    const id = window.setInterval(ring, 2600);
    return () => {
      window.clearInterval(id);
      try { navigator.vibrate?.(0); } catch { /* unsupported */ }
    };
  }, [call?.phase, call?.busy, call?.id]);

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
                if (toast.group) openGroupFromAlert(toast.group.id);
                else openChatFromAlert(toast.from);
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
        {complimentToasts.map((c) => (
          <div key={`comp-${c.id}`} role="status"
            className="celebration-pop pointer-events-auto flex items-start gap-3 rounded-2xl border border-pink-200 bg-pink-50 p-3 shadow-lift">
            <span className="text-2xl" aria-hidden>💌</span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">Anonymous compliment</span>
              <span className="block text-sm text-ink/65">{c.text}</span>
            </span>
            <button type="button" aria-label="Dismiss compliment"
              onClick={() => {
                setComplimentToasts((prev) => prev.filter((x) => x.id !== c.id));
                void api('/api/social/compliments/seen',
                  { method: 'POST' }).catch(() => {});
              }}
              className="grid min-h-[36px] min-w-[36px] place-items-center rounded-full text-ink/40 hover:text-ink">
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
        {listenInvites.map((inv) => (
          <div key={`listen-${inv.id}`} role="status"
            className="celebration-pop pointer-events-auto flex items-start gap-3 rounded-2xl border border-ink/10 bg-white p-3 shadow-lift">
            <span className="text-2xl" aria-hidden>🎧</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">
                {inv.host.username} wants to listen together
              </span>
              <span className="mt-1 flex gap-1.5">
                <button type="button" className={btnDark}
                  onClick={() => {
                    sessionStorage.setItem('wersely-listen-session', inv.id);
                    setListenInvites((prev) => prev.filter((x) => x.id !== inv.id));
                    openChatFromAlert(inv.host);
                  }}>
                  Open chat to join
                </button>
                <button type="button" className={btnLight}
                  onClick={() => {
                    void api(`/api/social/listen/${inv.id}/decline`,
                      { method: 'POST' }).catch(() => {});
                    setListenInvites((prev) => prev.filter((x) => x.id !== inv.id));
                  }}>
                  Decline
                </button>
              </span>
            </span>
          </div>
        ))}
        {callNotice && !call && (
          <p role="status" className="pointer-events-auto rounded-2xl border border-ink/10 bg-ink px-4 py-3 text-sm font-medium text-paper shadow-lift">
            {callNotice}
          </p>
        )}
      </div>

      {call?.phase === 'incoming' && (
        <div className="fixed inset-0 z-[90] grid place-items-center bg-ink/60 p-5 backdrop-blur-sm">
          <div role="alertdialog" aria-modal="true"
            aria-label={`Incoming voice call from ${call.peer.username}`}
            className="celebration-pop w-full max-w-sm rounded-3xl bg-white p-6 text-center shadow-lift">
            <div className="relative mx-auto w-fit">
              <span aria-hidden
                className="absolute inset-0 animate-ping rounded-full bg-emerald-400/40" />
              <span aria-hidden
                className="absolute -inset-3 animate-pulse rounded-full border-2 border-emerald-300/70" />
              <span className="relative block">
                <UserAvatar user={call.peer} size="h-24 w-24 text-3xl" />
              </span>
            </div>
            <p className="mt-5 truncate font-display text-2xl font-semibold">
              {call.peer.username}
              <VerifiedBadge tier={call.peer.premium_tier} />
            </p>
            <p className="mt-1 text-sm font-medium text-ink/55" aria-live="assertive">
              📞 Incoming voice call…
            </p>
            <p className="mt-2 text-[11px] leading-relaxed text-ink/45">
              Audio-only, friends-only, peer-to-peer. Wersely never records
              or monitors calls.
            </p>
            <div className="mt-5 flex gap-3">
              <button type="button" disabled={call.busy} onClick={declineCall}
                className="flex min-h-[56px] flex-1 items-center justify-center gap-2 rounded-full bg-red-600 py-3 text-base font-bold text-white shadow transition hover:bg-red-700 active:scale-95 disabled:opacity-50">
                <PhoneOff className="h-5 w-5" /> Decline
              </button>
              <button type="button" disabled={call.busy} onClick={acceptCall}
                className="flex min-h-[56px] flex-1 animate-pulse items-center justify-center gap-2 rounded-full bg-emerald-600 py-3 text-base font-bold text-white shadow transition hover:bg-emerald-700 active:scale-95 disabled:animate-none disabled:opacity-50">
                {call.busy
                  ? <Loader2 className="h-5 w-5 animate-spin" />
                  : <Phone className="h-5 w-5" />}
                Accept
              </button>
            </div>
            <button type="button" aria-pressed={prefs.sound}
              onClick={() => {
                const next = { ...prefs, sound: !prefs.sound };
                saveAlertPrefs(next);
                if (next.sound) playChime();
              }}
              className="mt-4 inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-ink/55 transition hover:text-ink">
              {prefs.sound ? '🔊 Ring sound on' : '🔇 Ring sound off — tap to turn on'}
            </button>
          </div>
        </div>
      )}

      {call && call.phase !== 'incoming' && (
        <div role="dialog" aria-modal="false"
          aria-label={`Voice call with ${call.peer.username}`}
          className="celebration-pop fixed bottom-4 left-1/2 z-[80] w-[min(94vw,380px)] -translate-x-1/2 rounded-3xl border border-ink/10 bg-white p-5 shadow-lift sm:bottom-6">
          <div className="flex items-center gap-3">
            <UserAvatar user={call.peer} size="h-14 w-14" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-display text-xl font-semibold">{call.peer.username}</p>
              <p className="text-sm text-ink/55">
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
        </div>
      )}
    </>
  );
}


// ------------------------------------------------- gamification & more
// Daily streak/coins/badges/spin (server-stored per account; guests get
// a labelled local-only fallback), daily hard puzzle, anonymous
// compliments + question box, confessions wall, team workspace,
// listen-together (original WebAudio tracks) and message reactions.
const tzOffset = () => -new Date().getTimezoneOffset();
const REACTION_EMOJIS = ['❤️', '😂', '😮', '😢', '👍', '🔥', '🎉', '🙏'];

interface Reaction { emoji: string; count: number; mine: boolean;
  users?: Array<{ id: number; username: string;
    dp_sticker?: string | null }> }

function ReactionBar({ reactions, onReact, onRemove, light }: {
  reactions?: Reaction[];
  onReact: (emoji: string) => void;
  onRemove: () => void;
  light?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1">
      {(reactions || []).map((r) => (
        <button key={r.emoji} type="button"
          title={r.users?.map((u) => u.username).join(', ') || ''}
          aria-label={`${r.emoji} ${r.count}${r.mine ? ' (you reacted — tap to remove)' : ''}`}
          onClick={() => (r.mine ? onRemove() : onReact(r.emoji))}
          className={`rounded-full px-2 py-0.5 text-xs font-semibold transition active:scale-90 ${
            r.mine ? 'bg-accent text-white'
              : light ? 'bg-white/20 text-paper' : 'bg-paper text-ink/70'}`}>
          <span className="inline-flex items-center gap-1">
            {r.emoji} {r.count}
            {(r.users || []).slice(0, 3).map((u) => (
              <UserAvatar key={u.id} size="h-4 w-4"
                user={{ id: u.id, username: u.username,
                  dp_sticker: u.dp_sticker || null }} />
            ))}
          </span>
        </button>
      ))}
      <button type="button" aria-label="Add reaction" aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`rounded-full px-2 py-0.5 text-xs font-bold transition active:scale-90 ${
          light ? 'bg-white/15 text-paper/80' : 'bg-paper text-ink/50'}`}>
        😊+
      </button>
      {open && REACTION_EMOJIS.map((e) => (
        <button key={e} type="button" aria-label={`React ${e}`}
          onClick={() => { onReact(e); setOpen(false); }}
          className="rounded-full bg-white px-1.5 py-0.5 text-base shadow-card transition hover:scale-125 active:scale-90">
          {e}
        </button>
      ))}
    </div>
  );
}

interface GameState {
  coins: number; streak_days: number; total_merges: number;
  total_tools: number; spins: number; spin_available: boolean;
  unlocked_items: string[];
  badges: Array<{ id: string; emoji: string; name: string; hint: string;
    earned: boolean }>;
  shop: Array<{ id: string; name: string; emoji: string; price: number }>;
  note?: string;
}

const GUEST_GAME_KEY = 'wersely-guest-game';
interface GuestGame { coins: number; streak: number; lastDay: string;
  lastSpin: string; merges: number }
function loadGuestGame(): GuestGame {
  try {
    return { coins: 0, streak: 0, lastDay: '', lastSpin: '', merges: 0,
      ...JSON.parse(localStorage.getItem(GUEST_GAME_KEY) || '{}') };
  } catch {
    return { coins: 0, streak: 0, lastDay: '', lastSpin: '', merges: 0 };
  }
}

function GamePanel({ me }: { me: SocialUser | null }) {
  const [game, setGame] = useState<GameState | null>(null);
  const [guest, setGuest] = useState<GuestGame>(() => loadGuestGame());
  const [msg, setMsg] = useState('');
  const [spinning, setSpinning] = useState(false);
  const [rotation, setRotation] = useState(0);

  const load = useCallback(async () => {
    if (!me) return;
    try {
      const data = await api<{ game: GameState }>(
        `/api/social/game/me?tz_offset_minutes=${tzOffset()}`);
      setGame(data.game);
    } catch { /* quiet */ }
  }, [me]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const onGame = () => { void load(); setGuest(loadGuestGame()); };
    window.addEventListener('wersely-game', onGame);
    return () => window.removeEventListener('wersely-game', onGame);
  }, [load]);

  const spin = async () => {
    setSpinning(true); setMsg('');
    setRotation((r) => r + 1440 + Math.floor(Math.random() * 360));
    try {
      if (me) {
        const data = await api<{ prize: { label: string };
          game: GameState; new_badges: string[] }>('/api/social/game/spin', {
          method: 'POST',
          body: JSON.stringify({ tz_offset_minutes: tzOffset() }),
        });
        window.setTimeout(() => {
          setGame(data.game);
          setMsg(`🎉 You won ${data.prize.label}!`);
          setSpinning(false);
        }, 900);
      } else {
        const today = new Date().toDateString();
        if (guest.lastSpin === today) {
          setMsg('Already spun today — come back tomorrow! 🎡');
          setSpinning(false); return;
        }
        const prize = [10, 25, 50, 100][Math.floor(Math.random() * 4)];
        const next = { ...guest, coins: guest.coins + prize,
          lastSpin: today };
        localStorage.setItem(GUEST_GAME_KEY, JSON.stringify(next));
        window.setTimeout(() => {
          setGuest(next);
          setMsg(`🎉 You won ${prize} coins! (guest, this device only)`);
          setSpinning(false);
        }, 900);
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Spin failed.');
      setSpinning(false);
    }
  };

  const spend = async (itemId: string) => {
    try {
      const data = await api<{ game: GameState }>('/api/social/game/spend', {
        method: 'POST', body: JSON.stringify({ item_id: itemId }),
      });
      setGame(data.game); setMsg('Unlocked! 🎉');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Could not unlock.');
    }
  };

  const coins = me ? (game?.coins ?? 0) : guest.coins;
  const streak = me ? (game?.streak_days ?? 0) : guest.streak;
  const spinAvailable = me ? game?.spin_available
    : guest.lastSpin !== new Date().toDateString();
  return (
    <section aria-label="Streaks, coins and badges"
      className="rounded-2xl border border-ink/5 bg-white p-4 shadow-card">
      <h2 className="font-display text-xl font-semibold">
        <span className="emoji-bounce inline-block" aria-hidden>🎮</span>{' '}
        Streaks, coins &amp; badges
      </h2>
      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-2xl bg-paper px-2 py-3">
          <p className="text-2xl font-bold">🔥 {streak}</p>
          <p className="text-[11px] font-semibold text-ink/50">day streak</p>
        </div>
        <div className="rounded-2xl bg-paper px-2 py-3">
          <p className="text-2xl font-bold">🪙 {coins}</p>
          <p className="text-[11px] font-semibold text-ink/50">coins</p>
        </div>
        <div className="rounded-2xl bg-paper px-2 py-3">
          <p className="text-2xl font-bold">
            🏅 {game ? game.badges.filter((b) => b.earned).length : '–'}
          </p>
          <p className="text-[11px] font-semibold text-ink/50">badges</p>
        </div>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-ink/55">
        Earn coins for merges, tools, daily check-ins, streaks and the
        puzzle. {me
          ? 'Progress is saved to your account on the server.'
          : 'Guest mode: progress lives only in this browser — create a free profile to save it on the server.'}{' '}
        Coins are fun-only, no cash value.
      </p>
      <div className="mt-3 flex items-center gap-4">
        <div aria-hidden
          className="grid h-24 w-24 shrink-0 place-items-center rounded-full text-3xl shadow-card transition-transform duration-[900ms] ease-out"
          style={{
            transform: `rotate(${rotation}deg)`,
            background: 'conic-gradient(#f59e0b 0 45deg,#ef4444 45deg 90deg,#8b5cf6 90deg 135deg,#06b6d4 135deg 180deg,#22c55e 180deg 225deg,#ec4899 225deg 270deg,#eab308 270deg 315deg,#3b82f6 315deg 360deg)',
          }}>
          <span className="grid h-10 w-10 place-items-center rounded-full bg-white text-xl">🎡</span>
        </div>
        <div>
          <button type="button" onClick={spin}
            disabled={spinning || spinAvailable === false}
            className={btnDark}>
            {spinning ? 'Spinning…'
              : spinAvailable === false ? 'Spun today ✓'
              : '🎡 Daily spin — free'}
          </button>
          <p className="mt-1.5 text-xs text-ink/50">
            Once a day. Win coins or a cosmetic unlock.
          </p>
          {msg && <p role="status" className="mt-1 text-sm font-semibold text-accent">{msg}</p>}
        </div>
      </div>
      {game && (
        <>
          <div className="mt-4 flex flex-wrap gap-1.5" aria-label="Badges">
            {game.badges.map((b) => (
              <span key={b.id} title={`${b.name} — ${b.hint}`}
                className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                  b.earned ? 'bg-amber-100 text-amber-900'
                    : 'bg-paper text-ink/35 grayscale'}`}>
                {b.emoji} {b.name}
              </span>
            ))}
          </div>
          <h3 className="mt-4 text-sm font-semibold">Coin shop</h3>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {game.shop.map((item) => {
              const owned = game.unlocked_items.includes(item.id);
              return (
                <div key={item.id}
                  className="flex items-center gap-2 rounded-2xl bg-paper px-3 py-2.5">
                  <span className="text-xl" aria-hidden>{item.emoji}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{item.name}</span>
                    <span className="text-xs text-ink/50">🪙 {item.price}</span>
                  </span>
                  <button type="button" disabled={owned}
                    onClick={() => spend(item.id)} className={btnLight}>
                    {owned ? 'Owned ✓' : 'Unlock'}
                  </button>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

interface PuzzleData { day: string; attempted: boolean;
  correct: boolean | null; points: number; elapsed_seconds: number | null;
  puzzle: { id: number; category: string; question: string;
    choices: string[] | null } }

function PuzzlePanel() {
  const [data, setData] = useState<PuzzleData | null>(null);
  const [choice, setChoice] = useState('');
  const [result, setResult] = useState('');
  const [board, setBoard] = useState<{ daily: Array<Record<string, unknown>>;
    all_time: Array<Record<string, unknown>> } | null>(null);
  const [seconds, setSeconds] = useState(0);
  const startedRef = useRef<number | null>(null);

  const loadBoard = useCallback(async () => {
    try {
      setBoard(await api(`/api/social/puzzle/leaderboard?tz_offset_minutes=${tzOffset()}`));
    } catch { /* quiet */ }
  }, []);
  useEffect(() => {
    (async () => {
      try {
        const d = await api<PuzzleData & { ok: boolean }>(
          `/api/social/puzzle/today?tz_offset_minutes=${tzOffset()}`);
        setData(d);
        if (!d.attempted) startedRef.current = Date.now();
      } catch { /* signed out */ }
      void loadBoard();
    })();
  }, [loadBoard]);
  useEffect(() => {
    if (!data || data.attempted || result) return;
    const id = window.setInterval(() => {
      if (startedRef.current) {
        setSeconds(Math.floor((Date.now() - startedRef.current) / 1000));
      }
    }, 500);
    return () => window.clearInterval(id);
  }, [data, result]);

  const answer = async () => {
    if (!choice) return;
    try {
      const r = await api<{ correct: boolean; correct_answer: string;
        points: number; coins_earned: number; elapsed_seconds: number }>(
        '/api/social/puzzle/answer', {
          method: 'POST',
          body: JSON.stringify({ answer: choice,
            tz_offset_minutes: tzOffset() }),
        });
      setResult(r.correct
        ? `🎉 Correct in ${r.elapsed_seconds}s! +${r.points} points, +${r.coins_earned} coins.`
        : `❌ Not quite — the answer was ${r.correct_answer}. New puzzle tomorrow!`);
      setData((d) => (d ? { ...d, attempted: true, correct: r.correct,
        points: r.points, elapsed_seconds: r.elapsed_seconds } : d));
      window.dispatchEvent(new CustomEvent('wersely-game'));
      void loadBoard();
    } catch (err) {
      setResult(err instanceof Error ? err.message : 'Could not answer.');
    }
  };

  if (!data) return null;
  return (
    <section aria-label="Daily hard puzzle"
      className="rounded-2xl border border-ink/5 bg-white p-4 shadow-card">
      <h2 className="font-display text-xl font-semibold">
        <span className="emoji-bounce inline-block" aria-hidden>🧩</span>{' '}
        Daily hard puzzle
        <span className="ml-2 rounded-full bg-accent-soft px-2 py-0.5 align-middle text-[11px] font-bold uppercase tracking-wider text-accent">
          {data.puzzle.category}
        </span>
      </h2>
      <p className="mt-1 text-xs text-ink/50">
        One of 1000 original questions, same for everyone today.
        {!data.attempted && !result && <> ⏱️ {seconds}s — faster = more points.</>}
      </p>
      <p className="mt-3 rounded-2xl bg-paper px-4 py-3 font-medium">
        {data.puzzle.question}
      </p>
      {data.attempted && !result ? (
        <p role="status" className="mt-3 text-sm font-semibold">
          {data.correct
            ? `✅ Solved today in ${data.elapsed_seconds}s · ${data.points} points`
            : '❌ Attempted today — new puzzle tomorrow!'}
        </p>
      ) : !result && (
        <>
          <div className="mt-3 grid grid-cols-2 gap-2">
            {(data.puzzle.choices || []).map((c) => (
              <button key={c} type="button" aria-pressed={choice === c}
                onClick={() => setChoice(c)}
                className={`min-h-[48px] rounded-2xl border px-3 py-2.5 font-semibold transition active:scale-95 ${
                  choice === c ? 'border-accent bg-accent-soft'
                    : 'border-ink/10 bg-white hover:border-accent'}`}>
                {c}
              </button>
            ))}
          </div>
          <button type="button" disabled={!choice} onClick={answer}
            className={`${btnDark} mt-3`}>
            Lock in answer (once only)
          </button>
        </>
      )}
      {result && <p role="status" className="mt-3 text-sm font-semibold text-accent">{result}</p>}
      {board && (board.daily.length > 0 || board.all_time.length > 0) && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {([['🏆 Today', board.daily], ['👑 All-time', board.all_time]] as const)
            .map(([title, rows]) => (
              <div key={title}>
                <h3 className="text-sm font-semibold">{title}</h3>
                <ol className="mt-1.5 space-y-1 text-sm">
                  {rows.slice(0, 5).map((r, i) => (
                    <li key={i} className="flex justify-between rounded-xl bg-paper px-3 py-1.5">
                      <span className="truncate font-medium">
                        {i + 1}. {String(r.username)}
                      </span>
                      <span className="shrink-0 text-ink/55">
                        {String(r.points)} pts
                        {r.elapsed_seconds ? ` · ${String(r.elapsed_seconds)}s` : ''}
                      </span>
                    </li>
                  ))}
                  {rows.length === 0 && (
                    <li className="text-ink/45">No solvers yet — be first!</li>
                  )}
                </ol>
              </div>
            ))}
        </div>
      )}
    </section>
  );
}

function ComplimentsPanel({ friends }: { friends: SocialUser[] }) {
  const [bank, setBank] = useState<string[]>([]);
  const [recent, setRecent] = useState<Array<{ id: number; text: string }>>([]);
  const [friendId, setFriendId] = useState('');
  const [pick, setPick] = useState('');
  const [custom, setCustom] = useState('');
  const [msg, setMsg] = useState('');
  useEffect(() => {
    (async () => {
      try {
        const b = await api<{ compliments: string[] }>('/api/social/compliments/bank');
        setBank(b.compliments);
        const inc = await api<{ recent: Array<{ id: number; text: string }> }>(
          '/api/social/compliments/incoming');
        setRecent(inc.recent);
      } catch { /* quiet */ }
    })();
  }, []);
  const send = async () => {
    if (!friendId) { setMsg('Pick a friend first.'); return; }
    try {
      const r = await api<{ message: string }>(
        `/api/social/compliments/${friendId}`, {
          method: 'POST',
          body: JSON.stringify(custom.trim()
            ? { custom: custom.trim(), tz_offset_minutes: tzOffset() }
            : { bank_index: Number(pick), tz_offset_minutes: tzOffset() }),
        });
      setMsg(r.message); setCustom('');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Could not send.');
    }
  };
  return (
    <section aria-label="Anonymous compliments"
      className="rounded-2xl border border-ink/5 bg-white p-4 shadow-card">
      <h2 className="font-display text-xl font-semibold">
        <span className="emoji-bounce inline-block" aria-hidden>💌</span>{' '}
        Daily compliment
      </h2>
      <p className="mt-1 text-xs leading-relaxed text-ink/55">
        Send one anonymous compliment per friend per day. They see the
        words, never your name (sender stored server-side only for abuse
        handling).
      </p>
      {recent.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {recent.slice(0, 3).map((c) => (
            <li key={c.id} className="rounded-2xl bg-accent-soft/50 px-3.5 py-2.5 text-sm">
              💌 {c.text}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 space-y-2">
        <select value={friendId} onChange={(e) => setFriendId(e.target.value)}
          aria-label="Friend to compliment"
          className="min-h-[44px] w-full rounded-full border border-ink/10 bg-white px-3.5 py-2 text-sm outline-none focus:border-accent">
          <option value="">Choose a friend…</option>
          {friends.map((f) => (
            <option key={f.id} value={f.id}>{f.username}</option>
          ))}
        </select>
        <select value={pick} onChange={(e) => setPick(e.target.value)}
          aria-label="Pick a compliment"
          className="min-h-[44px] w-full rounded-full border border-ink/10 bg-white px-3.5 py-2 text-sm outline-none focus:border-accent">
          <option value="">Pick a compliment…</option>
          {bank.map((c, i) => <option key={i} value={i}>{c}</option>)}
        </select>
        <input value={custom} maxLength={200}
          onChange={(e) => setCustom(e.target.value)}
          placeholder="…or write your own (filtered, kind only)"
          aria-label="Custom compliment"
          className="min-h-[44px] w-full rounded-full border border-ink/10 px-4 py-2 text-sm outline-none focus:border-accent" />
        <button type="button" onClick={send} className={btnDark}>
          Send anonymously 💌
        </button>
        {msg && <p role="status" className="text-sm font-medium text-accent">{msg}</p>}
      </div>
    </section>
  );
}

interface AnonQuestion { id: number; question: string;
  answer: string | null; status: string; reported?: boolean }

function QuestionsPanel({ me, onMe }: {
  me: SocialUser; onMe: (u: SocialUser) => void;
}) {
  const [questions, setQuestions] = useState<AnonQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [msg, setMsg] = useState('');
  const load = useCallback(async () => {
    try {
      const d = await api<{ questions: AnonQuestion[] }>('/api/social/questions/me');
      setQuestions(d.questions);
    } catch { /* quiet */ }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const actQ = async (fn: () => Promise<{ message?: string }>) => {
    try {
      const r = await fn();
      if (r.message) setMsg(r.message);
      await load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Something went wrong.');
    }
  };
  return (
    <section aria-label="Anonymous question box"
      className="rounded-2xl border border-ink/5 bg-white p-4 shadow-card">
      <h2 className="font-display text-xl font-semibold">
        <span className="emoji-bounce inline-block" aria-hidden>❓</span>{' '}
        Anonymous question box
      </h2>
      <label className="mt-3 flex items-start gap-2.5 text-sm">
        <input type="checkbox" checked={Boolean(me.anon_questions_open)}
          onChange={async (e) => {
            try {
              const d = await api<{ user: SocialUser }>('/api/social/me', {
                method: 'PATCH',
                body: JSON.stringify({ anon_questions_open: e.target.checked }),
              });
              onMe(d.user);
              setMsg(e.target.checked
                ? 'Question box open — people can ask you anonymously.'
                : 'Question box closed.');
            } catch { setMsg('Could not save.'); }
          }}
          className="mt-0.5 h-4 w-4 shrink-0 accent-[#b45309]" />
        <span>
          <strong>Open my question box</strong>
          <span className="block text-xs leading-relaxed text-ink/55">
            Anyone signed in can ask anonymously. You never see who asked
            (their account is stored server-side only so abuse can be
            reported/blocked). You choose what to answer publicly.
          </span>
        </span>
      </label>
      {msg && <p role="status" className="mt-2 text-sm font-medium text-accent">{msg}</p>}
      <ul className="mt-3 space-y-2">
        {questions.map((q) => (
          <li key={q.id} className="rounded-2xl bg-paper px-3.5 py-3">
            <p className="text-sm"><strong>Anonymous:</strong> {q.question}</p>
            {q.answer
              ? <p className="mt-1 text-sm text-ink/70">💬 {q.answer}</p>
              : (
                <div className="mt-2 flex gap-2">
                  <input value={answers[q.id] || ''} maxLength={1000}
                    onChange={(e) => setAnswers(
                      (a) => ({ ...a, [q.id]: e.target.value }))}
                    placeholder="Answer publicly…"
                    aria-label="Your public answer"
                    className="min-h-[44px] min-w-0 flex-1 rounded-full border border-ink/10 bg-white px-3.5 py-2 text-sm outline-none focus:border-accent" />
                  <button type="button" className={btnDark}
                    disabled={!(answers[q.id] || '').trim()}
                    onClick={() => actQ(() => api(
                      `/api/social/questions/${q.id}/answer`, {
                        method: 'POST',
                        body: JSON.stringify({ answer: answers[q.id] }),
                      }))}>
                    Answer
                  </button>
                </div>
              )}
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button type="button" className={btnLight}
                onClick={() => actQ(() => api(
                  `/api/social/questions/${q.id}/report`,
                  { method: 'POST' }))}>
                <Flag className="h-3.5 w-3.5" /> Report
              </button>
              <button type="button" className={btnLight}
                onClick={() => actQ(() => api(
                  `/api/social/questions/${q.id}/block-asker`,
                  { method: 'POST' }))}>
                <Ban className="h-3.5 w-3.5" /> Block asker
              </button>
              <button type="button" className={btnLight}
                onClick={() => actQ(() => api(
                  `/api/social/questions/${q.id}`,
                  { method: 'DELETE' }))}>
                <Trash2 className="h-3.5 w-3.5" /> Delete
              </button>
            </div>
          </li>
        ))}
        {questions.length === 0 && (
          <li className="text-sm text-ink/50">
            No questions yet{me.anon_questions_open
              ? ' — share your profile and wait for curious minds!'
              : ' — open your box above to receive some.'}
          </li>
        )}
      </ul>
    </section>
  );
}

interface Confession { id: number; text: string; mine: boolean;
  created_at: number; reactions: Reaction[] }

function ConfessionsPanel() {
  const [items, setItems] = useState<Confession[]>([]);
  const [draft, setDraft] = useState('');
  const [msg, setMsg] = useState('');
  const load = useCallback(async () => {
    try {
      const d = await api<{ confessions: Confession[] }>('/api/social/confessions');
      setItems(d.confessions);
    } catch { /* quiet */ }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const post = async () => {
    try {
      const r = await api<{ message: string }>('/api/social/confessions', {
        method: 'POST', body: JSON.stringify({ text: draft.trim() }),
      });
      setMsg(r.message); setDraft(''); await load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Could not post.');
    }
  };
  const react = async (c: Confession, emoji: string | null) => {
    try {
      const r = await api<{ confession: Confession }>(
        `/api/social/confessions/${c.id}/reactions`, emoji
          ? { method: 'POST', body: JSON.stringify({ emoji }) }
          : { method: 'DELETE' });
      setItems((prev) => prev.map(
        (x) => (x.id === c.id ? r.confession : x)));
    } catch { /* quiet */ }
  };
  return (
    <section aria-label="Confessions wall"
      className="rounded-2xl border border-ink/5 bg-white p-4 shadow-card">
      <h2 className="font-display text-xl font-semibold">
        <span className="emoji-bounce inline-block" aria-hidden>🤫</span>{' '}
        Confessions wall
      </h2>
      <p className="mt-1 text-xs leading-relaxed text-ink/55">
        Post anonymously — nobody sees who you are (your account is stored
        server-side only for abuse handling). Posts{' '}
        <strong>auto-delete after 24 hours</strong>. Same safety filter as
        chat: no phone numbers, offensive or illegal content. Confessions
        are other users' words; Wersely can't guarantee their truth or
        anyone's behaviour — you're responsible for what you post.
      </p>
      <div className="mt-3 flex gap-2">
        <input value={draft} maxLength={500}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Confess something… (anonymous, 24h)"
          aria-label="Your anonymous confession"
          className="min-h-[44px] min-w-0 flex-1 rounded-full border border-ink/10 px-4 py-2 text-sm outline-none focus:border-accent" />
        <button type="button" disabled={draft.trim().length < 3}
          onClick={post} className={btnDark}>Post</button>
      </div>
      {msg && <p role="status" className="mt-2 text-sm font-medium text-accent">{msg}</p>}
      <ul className="mt-3 space-y-2">
        {items.map((c) => (
          <li key={c.id} className="rounded-2xl bg-paper px-3.5 py-3">
            <p className="text-sm leading-relaxed">{c.text}</p>
            <p className="mt-1 text-[11px] text-ink/40">
              Anonymous{c.mine ? ' (you)' : ''} · disappears in{' '}
              {Math.max(1, Math.round(
                (c.created_at + 86400 - Date.now() / 1000) / 3600))}h
            </p>
            <ReactionBar reactions={c.reactions}
              onReact={(e) => react(c, e)}
              onRemove={() => react(c, null)} />
            <div className="mt-1.5 flex gap-1.5">
              {!c.mine && (
                <button type="button" className={btnLight}
                  onClick={async () => {
                    try {
                      const r = await api<{ message: string }>(
                        `/api/social/confessions/${c.id}/report`,
                        { method: 'POST' });
                      setMsg(r.message); await load();
                    } catch { /* quiet */ }
                  }}>
                  <Flag className="h-3.5 w-3.5" /> Report
                </button>
              )}
              {c.mine && (
                <button type="button" className={btnLight}
                  onClick={async () => {
                    await api(`/api/social/confessions/${c.id}`,
                      { method: 'DELETE' }).catch(() => {});
                    await load();
                  }}>
                  <Trash2 className="h-3.5 w-3.5" /> Delete mine
                </button>
              )}
            </div>
          </li>
        ))}
        {items.length === 0 && (
          <li className="text-sm text-ink/50">
            Quiet wall… be the first confession today 🤫
          </li>
        )}
      </ul>
    </section>
  );
}

interface TeamMember { id: number; username: string; role: string;
  merges: number; tools: number; streak_days: number }
interface TeamDetail { id: number; name: string; owner_id: number;
  my_role: string | null; members: TeamMember[];
  invited: TeamMember[];
  activity: { total_merges: number; total_tools: number;
    member_count: number };
  announcements: Array<{ id: number; text: string; author: string;
    created_at: number }>;
  events: Array<{ kind: string; detail: string; actor: string;
    created_at: number }>;
  note: string }

function TeamsPanel({ me }: { me: SocialUser }) {
  const [teams, setTeams] = useState<Array<{ id: number; name: string;
    my_role: string }>>([]);
  const [invites, setInvites] = useState<Array<{ id: number;
    name: string }>>([]);
  const [team, setTeam] = useState<TeamDetail | null>(null);
  const [name, setName] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [announce, setAnnounce] = useState('');
  const [msg, setMsg] = useState('');
  const load = useCallback(async () => {
    try {
      const d = await api<{ teams: typeof teams; invites: typeof invites }>(
        '/api/social/teams/mine');
      setTeams(d.teams); setInvites(d.invites);
    } catch { /* quiet */ }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const open = async (id: number) => {
    try {
      const d = await api<{ team: TeamDetail }>(`/api/social/teams/${id}`);
      setTeam(d.team);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Could not open team.');
    }
  };
  const actT = async (fn: () => Promise<{ message?: string;
    team?: TeamDetail }>) => {
    try {
      const r = await fn();
      if (r.message) setMsg(r.message);
      if (r.team) setTeam(r.team);
      await load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Something went wrong.');
    }
  };
  return (
    <section aria-label="Team workspace"
      className="rounded-2xl border border-ink/5 bg-white p-4 shadow-card">
      <h2 className="font-display text-xl font-semibold">
        <span className="emoji-bounce inline-block" aria-hidden>👥</span>{' '}
        Team workspace
      </h2>
      <p className="mt-1 text-xs leading-relaxed text-ink/55">
        Create a team, invite by username, share announcements and see
        team activity. <strong>Documents are never stored or shared</strong>{' '}
        in a team — PDFs stay private.
      </p>
      {msg && <p role="status" className="mt-2 text-sm font-medium text-accent">{msg}</p>}
      {invites.map((t) => (
        <div key={t.id}
          className="mt-2 flex flex-wrap items-center gap-2 rounded-2xl bg-accent-soft/50 px-3.5 py-2.5 text-sm">
          <span className="flex-1">Invited to <strong>{t.name}</strong></span>
          <button type="button" className={btnDark}
            onClick={() => actT(() => api(`/api/social/teams/${t.id}/accept`,
              { method: 'POST' }))}>Accept</button>
          <button type="button" className={btnLight}
            onClick={() => actT(() => api(`/api/social/teams/${t.id}/decline`,
              { method: 'POST' }))}>Decline</button>
        </div>
      ))}
      <div className="mt-3 flex flex-wrap gap-2">
        {teams.map((t) => (
          <button key={t.id} type="button" onClick={() => open(t.id)}
            className={team?.id === t.id ? btnDark : btnLight}>
            {t.name} · {t.my_role}
          </button>
        ))}
      </div>
      <div className="mt-3 flex gap-2">
        <input value={name} maxLength={60}
          onChange={(e) => setName(e.target.value)}
          placeholder="New team name…"
          aria-label="New team name"
          className="min-h-[44px] min-w-0 flex-1 rounded-full border border-ink/10 px-4 py-2 text-sm outline-none focus:border-accent" />
        <button type="button" disabled={name.trim().length < 2}
          className={btnDark}
          onClick={() => actT(async () => {
            const r = await api<{ team: TeamDetail }>('/api/social/teams', {
              method: 'POST', body: JSON.stringify({ name: name.trim() }),
            });
            setName('');
            return r;
          })}>
          Create team
        </button>
      </div>
      {team && (
        <div className="mt-4 rounded-2xl bg-paper px-3.5 py-3">
          <p className="font-display text-lg font-semibold">
            {team.name}
            <span className="ml-2 text-xs font-semibold text-ink/50">
              you: {team.my_role} · {team.activity.member_count} members ·{' '}
              🧲 {team.activity.total_merges} merges · 🛠️{' '}
              {team.activity.total_tools} tools
            </span>
          </p>
          <ul className="mt-2 space-y-1.5">
            {team.members.map((m) => (
              <li key={m.id}
                className="flex flex-wrap items-center gap-2 rounded-xl bg-white px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate font-medium">
                  {m.username}
                  <span className="ml-1.5 text-xs text-ink/45">
                    {m.role} · 🔥{m.streak_days} · 🧲{m.merges}
                  </span>
                </span>
                {team.owner_id === me.id && m.id !== me.id && (
                  <>
                    <button type="button" className={btnLight}
                      onClick={() => actT(() => api(
                        `/api/social/teams/${team.id}/role`, {
                          method: 'POST',
                          body: JSON.stringify({ user_id: m.id,
                            role: m.role === 'admin' ? 'member' : 'admin' }),
                        }))}>
                      {m.role === 'admin' ? 'Make member' : 'Make admin'}
                    </button>
                    <button type="button" className={btnLight}
                      onClick={() => actT(() => api(
                        `/api/social/teams/${team.id}/remove/${m.id}`,
                        { method: 'POST' }))}>
                      Remove
                    </button>
                  </>
                )}
              </li>
            ))}
            {team.invited.map((m) => (
              <li key={m.id} className="px-3 py-1 text-sm text-ink/45">
                ⏳ {m.username} — invite pending
              </li>
            ))}
          </ul>
          {(team.my_role === 'owner' || team.my_role === 'admin') && (
            <div className="mt-3 flex gap-2">
              <input value={inviteName}
                onChange={(e) => setInviteName(e.target.value)}
                placeholder="Invite by username…"
                aria-label="Invite by username"
                className="min-h-[44px] min-w-0 flex-1 rounded-full border border-ink/10 bg-white px-4 py-2 text-sm outline-none focus:border-accent" />
              <button type="button" disabled={!inviteName.trim()}
                className={btnDark}
                onClick={() => actT(async () => {
                  const r = await api<{ message: string }>(
                    `/api/social/teams/${team.id}/invite`, {
                      method: 'POST',
                      body: JSON.stringify({ username: inviteName.trim() }),
                    });
                  setInviteName('');
                  await open(team.id);
                  return r;
                })}>
                Invite
              </button>
            </div>
          )}
          <h3 className="mt-4 text-sm font-semibold">📣 Announcements</h3>
          <ul className="mt-1.5 space-y-1.5">
            {team.announcements.map((a) => (
              <li key={a.id} className="rounded-xl bg-white px-3 py-2 text-sm">
                {a.text}
                <span className="block text-[11px] text-ink/40">
                  {a.author} · {new Date(a.created_at * 1000).toLocaleString()}
                </span>
              </li>
            ))}
            {team.announcements.length === 0 && (
              <li className="text-sm text-ink/45">No announcements yet.</li>
            )}
          </ul>
          <div className="mt-2 flex gap-2">
            <input value={announce} maxLength={500}
              onChange={(e) => setAnnounce(e.target.value)}
              placeholder="Post an announcement… (filtered)"
              aria-label="Team announcement"
              className="min-h-[44px] min-w-0 flex-1 rounded-full border border-ink/10 bg-white px-4 py-2 text-sm outline-none focus:border-accent" />
            <button type="button" disabled={announce.trim().length < 2}
              className={btnDark}
              onClick={() => actT(async () => {
                const r = await api<{ team: TeamDetail }>(
                  `/api/social/teams/${team.id}/announcements`, {
                    method: 'POST',
                    body: JSON.stringify({ text: announce.trim() }),
                  });
                setAnnounce('');
                return r;
              })}>
              Post
            </button>
          </div>
          {team.events.length > 0 && (
            <>
              <h3 className="mt-4 text-sm font-semibold">Recent activity</h3>
              <ul className="mt-1 space-y-0.5 text-xs text-ink/55">
                {team.events.slice(0, 8).map((e, i) => (
                  <li key={i}>
                    {e.actor} · {e.kind}
                    {e.detail ? ` · ${e.detail}` : ''} ·{' '}
                    {new Date(e.created_at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            {team.owner_id === me.id ? (
              <button type="button" className={btnLight}
                onClick={() => actT(async () => {
                  const r = await api<{ message: string }>(
                    `/api/social/teams/${team.id}`, { method: 'DELETE' });
                  setTeam(null);
                  return r;
                })}>
                <Trash2 className="h-3.5 w-3.5" /> Delete team
              </button>
            ) : (
              <button type="button" className={btnLight}
                onClick={() => actT(async () => {
                  const r = await api<{ message: string }>(
                    `/api/social/teams/${team.id}/leave`,
                    { method: 'POST' });
                  setTeam(null);
                  return r;
                })}>
                Leave team
              </button>
            )}
          </div>
          <p className="mt-2 text-[11px] text-ink/45">{team.note}</p>
        </div>
      )}
    </section>
  );
}

// ---- listen together: original WebAudio generated tracks ----
interface ListenTrack { id: string; title: string; mood: string;
  emoji: string; bpm: number }
interface ListenSession { id: string; status: string; i_am_host: boolean;
  host_id: number; guest_id: number; track_id: string; playing: boolean;
  position: number; tracks: ListenTrack[] }

const TRACK_SEEDS: Record<string, { root: number; scale: number[];
  chords: number[][] }> = {
  'lofi-rain': { root: 220, scale: [0, 3, 5, 7, 10],
    chords: [[0, 3, 7], [-4, 0, 3], [-2, 2, 5], [-5, -1, 2]] },
  'sunset-piano': { root: 261.6, scale: [0, 2, 4, 7, 9],
    chords: [[0, 4, 7], [-3, 0, 4], [5, 9, 12], [7, 11, 14]] },
  'chai-groove': { root: 196, scale: [0, 2, 4, 7, 9],
    chords: [[0, 4, 7], [5, 9, 12], [7, 11, 14], [4, 7, 11]] },
  'midnight-drive': { root: 174.6, scale: [0, 3, 5, 7, 10],
    chords: [[0, 3, 7], [3, 7, 10], [-2, 2, 5], [5, 8, 12]] },
  'monsoon-jazz': { root: 233.1, scale: [0, 2, 3, 7, 9],
    chords: [[0, 4, 10], [5, 9, 15], [2, 6, 12], [7, 11, 17]] },
  'morning-raga': { root: 293.7, scale: [0, 2, 4, 6, 7, 9, 11],
    chords: [[0, 7, 12], [2, 9, 14], [4, 11, 16], [7, 14, 19]] },
};

function ListenPanel({ chatWith, me }: {
  chatWith: SocialUser; me: SocialUser;
}) {
  const [session, setSession] = useState<ListenSession | null>(null);
  const [invite, setInvite] = useState<ListenSession | null>(null);
  const [tracks, setTracks] = useState<ListenTrack[]>([]);
  const [trackId, setTrackId] = useState('lofi-rain');
  const [volume, setVolume] = useState(0.7);
  const [error, setError] = useState('');
  const engineRef = useRef<{ ctx: AudioContext; gain: GainNode;
    timer: number; key: string } | null>(null);
  const sessionRef = useRef<ListenSession | null>(null);
  sessionRef.current = session;

  const stopAudio = useCallback(() => {
    const eng = engineRef.current;
    if (eng) {
      window.clearInterval(eng.timer);
      void eng.ctx.close().catch(() => {});
      engineRef.current = null;
    }
  }, []);

  const startAudio = useCallback((sess: ListenSession) => {
    const track = sess.tracks.find((t) => t.id === sess.track_id)
      || tracks.find((t) => t.id === sess.track_id);
    const bpm = track?.bpm || 72;
    const seed = TRACK_SEEDS[sess.track_id] || TRACK_SEEDS['lofi-rain'];
    const key = `${sess.track_id}:${sess.playing}`;
    if (engineRef.current?.key === key && sess.playing) return;
    stopAudio();
    if (!sess.playing || sess.status !== 'active') return;
    const Ctx = window.AudioContext
      || (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctx) { setError('This browser cannot play generated audio.'); return; }
    const ctx = new Ctx();
    const gain = ctx.createGain();
    gain.gain.value = volume * 0.5;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass'; filter.frequency.value = 2400;
    gain.connect(filter); filter.connect(ctx.destination);
    const eighth = 60 / bpm / 2;
    let step = Math.floor(sess.position / eighth);
    let nextTime = ctx.currentTime + 0.08;
    const note = (semi: number, at: number, dur: number, type: OscillatorType,
      vol: number) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.value = seed.root * Math.pow(2, semi / 12);
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(vol, at + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, at + dur);
      osc.connect(g); g.connect(gain);
      osc.start(at); osc.stop(at + dur + 0.05);
    };
    const schedule = () => {
      while (nextTime < ctx.currentTime + 0.45) {
        const bar = Math.floor(step / 8) % seed.chords.length;
        if (step % 8 === 0) {
          seed.chords[bar].forEach((semi) =>
            note(semi, nextTime, eighth * 8, 'triangle', 0.06));
          note(seed.chords[bar][0] - 12, nextTime, eighth * 4, 'sine', 0.12);
        }
        // Deterministic gentle melody from the step number.
        const pick = Math.abs(Math.sin(step * 12.9898) * 43758.5453) % 1;
        if (pick > 0.35) {
          const semi = seed.scale[Math.floor(pick * seed.scale.length)
            % seed.scale.length] + 12;
          note(semi, nextTime, eighth * 1.8, 'sine', 0.09);
        }
        step += 1;
        nextTime += eighth;
      }
    };
    schedule();
    const timer = window.setInterval(schedule, 180);
    engineRef.current = { ctx, gain, timer, key };
    void ctx.resume().catch(() => {});
  }, [stopAudio, tracks, volume]);

  useEffect(() => () => stopAudio(), [stopAudio]);
  useEffect(() => {
    if (engineRef.current) {
      engineRef.current.gain.gain.value = volume * 0.5;
    }
  }, [volume]);

  const applySession = useCallback((sess: ListenSession | null) => {
    setSession(sess);
    if (sess && sess.status === 'active') startAudio(sess);
    else stopAudio();
  }, [startAudio, stopAudio]);

  // Load tracks + any pending invite/session for this friend.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const d = await api<{ tracks: ListenTrack[] }>('/api/social/listen/tracks');
        if (alive) setTracks(d.tracks);
        const pending = sessionStorage.getItem('wersely-listen-session');
        if (pending) {
          const s = await api<{ session: ListenSession }>(
            `/api/social/listen/${pending}`);
          if (alive && (s.session.host_id === chatWith.id
              || s.session.guest_id === chatWith.id)) {
            applySession(s.session);
            return;
          }
        }
        const inc = await api<{ invites: Array<ListenSession & {
          host: SocialUser }> }>('/api/social/listen/incoming');
        const mine = inc.invites.find((i) => i.host_id === chatWith.id);
        if (alive && mine) setInvite(mine);
      } catch { /* quiet */ }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatWith.id]);

  // Poll session state for sync (host controls, guest follows).
  useEffect(() => {
    if (!session || session.status === 'ended'
        || session.status === 'declined'
        || session.status === 'expired') return;
    const id = window.setInterval(async () => {
      try {
        const d = await api<{ session: ListenSession }>(
          `/api/social/listen/${session.id}`);
        const prev = sessionRef.current;
        if (!prev || prev.status !== d.session.status
            || prev.track_id !== d.session.track_id
            || prev.playing !== d.session.playing) {
          applySession(d.session);
        } else {
          setSession(d.session);
        }
        if (d.session.status === 'ended') {
          sessionStorage.removeItem('wersely-listen-session');
        }
      } catch { /* quiet */ }
    }, 2000);
    return () => window.clearInterval(id);
  }, [session?.id, session?.status, applySession]);

  const start = async () => {
    setError('');
    try {
      const d = await api<{ session: ListenSession }>(
        `/api/social/listen/${chatWith.id}`, {
          method: 'POST', body: JSON.stringify({ track_id: trackId }),
        });
      sessionStorage.setItem('wersely-listen-session', d.session.id);
      applySession(d.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start.');
    }
  };
  const join = async (sess: ListenSession) => {
    try {
      const d = await api<{ session: ListenSession }>(
        `/api/social/listen/${sess.id}/join`, { method: 'POST' });
      sessionStorage.setItem('wersely-listen-session', d.session.id);
      setInvite(null);
      applySession(d.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not join.');
    }
  };
  const control = async (action: string, tid?: string) => {
    if (!session) return;
    try {
      const d = await api<{ session: ListenSession }>(
        `/api/social/listen/${session.id}/control`, {
          method: 'POST',
          body: JSON.stringify({ action, track_id: tid }),
        });
      applySession(d.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Control failed.');
    }
  };
  const leave = async () => {
    if (!session) return;
    try {
      await api(`/api/social/listen/${session.id}/leave`,
        { method: 'POST' });
    } catch { /* ignore */ }
    sessionStorage.removeItem('wersely-listen-session');
    applySession(null);
  };

  const currentTrack = (session?.tracks || tracks)
    .find((t) => t.id === (session?.track_id || trackId));
  return (
    <div className="border-b border-ink/5 bg-accent-soft/30 px-5 py-3"
      aria-label="Listen together">
      <p className="text-sm font-semibold">
        🎵 Listen together
        <span className="ml-2 text-xs font-medium text-ink/50">
          Original Wersely tracks — no copyrighted music, no links.
          {session?.i_am_host ? ' You are the host.' : session ? ` ${chatWith.username} is hosting.` : ''}
        </span>
      </p>
      {error && <p role="alert" className="mt-1 text-sm font-medium text-red-700">{error}</p>}
      {invite && !session && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          <span>{chatWith.username} invited you to listen together 🎧</span>
          <button type="button" className={btnDark}
            onClick={() => join(invite)}>Join &amp; play</button>
          <button type="button" className={btnLight}
            onClick={async () => {
              await api(`/api/social/listen/${invite.id}/decline`,
                { method: 'POST' }).catch(() => {});
              setInvite(null);
            }}>Decline</button>
        </div>
      )}
      {!session && !invite && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <select value={trackId} onChange={(e) => setTrackId(e.target.value)}
            aria-label="Choose a track"
            className="min-h-[44px] rounded-full border border-ink/10 bg-white px-3.5 py-2 text-sm outline-none focus:border-accent">
            {tracks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.emoji} {t.title} · {t.mood}
              </option>
            ))}
          </select>
          <button type="button" className={btnDark} onClick={start}>
            🎧 Invite {chatWith.username}
          </button>
        </div>
      )}
      {session && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">
            {currentTrack?.emoji} {currentTrack?.title}
            {' · '}{session.status === 'invited'
              ? `waiting for ${chatWith.username} to join…`
              : session.playing ? '▶ playing together'
              : '⏸ paused'}
            {' · '}{Math.floor(session.position / 60)}:
            {String(Math.floor(session.position % 60)).padStart(2, '0')}
          </span>
          {session.i_am_host && session.status === 'active' && (
            <>
              <button type="button" className={btnLight}
                onClick={() => control(session.playing ? 'pause' : 'play')}>
                {session.playing ? '⏸ Pause' : '▶ Play'}
              </button>
              <select value={session.track_id}
                aria-label="Change track (host)"
                onChange={(e) => control('track', e.target.value)}
                className="min-h-[44px] rounded-full border border-ink/10 bg-white px-3 py-2 text-sm outline-none focus:border-accent">
                {(session.tracks || tracks).map((t) => (
                  <option key={t.id} value={t.id}>{t.emoji} {t.title}</option>
                ))}
              </select>
            </>
          )}
          <label className="flex items-center gap-1.5 text-xs font-medium text-ink/55">
            🔊
            <input type="range" min={0} max={1} step={0.05} value={volume}
              aria-label="Volume"
              onChange={(e) => setVolume(Number(e.target.value))}
              className="w-20 accent-[#b45309]" />
          </label>
          <button type="button" className={btnLight} onClick={leave}>
            {session.i_am_host ? 'End session' : 'Leave'}
          </button>
          <span className="w-full text-[11px] text-ink/45">
            Sync is approximate (polling) — a second or two of drift is
            normal. Session ends when either of you leaves or blocks.
            Signed in as {me.username}.
          </span>
        </div>
      )}
    </div>
  );
}



// ------------------------------------------------- emoji package
// Full Unicode emoji picker (bundled data in emojiData.ts — characters
// + names only, rendered with the device emoji font; no copyrighted
// emoji image packs). Categories, search by name, recent emojis and
// skin-tone selection; inserts at the cursor. Emoji-only messages
// render big, and emoji in normal messages animate ("live emoji").
const RECENT_EMOJI_KEY = 'wersely-recent-emojis';
const SKIN_TONE_KEY = 'wersely-emoji-skin-tone';

function loadRecentEmojis(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_EMOJI_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((e) => typeof e === 'string').slice(0, 32) : [];
  } catch { return []; }
}

function rememberEmoji(emoji: string) {
  try {
    const next = [emoji, ...loadRecentEmojis().filter((e) => e !== emoji)].slice(0, 32);
    localStorage.setItem(RECENT_EMOJI_KEY, JSON.stringify(next));
  } catch { /* private mode */ }
}

function applySkinTone(emoji: string, supports: boolean, tone: string): string {
  if (!supports || !tone || emoji.includes('\u200d')) return emoji;
  return emoji.replace(/\ufe0f/g, '') + tone;
}

function EmojiPicker({ onPick }: { onPick: (emoji: string) => void }) {
  const [emojis, setEmojis] = useState<EmojiRow[]>([]);
  useEffect(() => {
    let alive = true;
    loadEmojiData().then((rows) => { if (alive) setEmojis(rows); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  const [category, setCategory] = useState('smileys');
  const [query, setQuery] = useState('');
  const [recent, setRecent] = useState<string[]>(() => loadRecentEmojis());
  const [toneIdx, setToneIdx] = useState<number>(() => {
    try { return Math.min(5, Math.max(0, Number(localStorage.getItem(SKIN_TONE_KEY) || 0))); }
    catch { return 0; }
  });
  const tone = SKIN_TONES[toneIdx] || '';
  const q = query.trim().toLowerCase();
  const shown: Array<[string, string, boolean]> = q
    ? emojis.filter((e) => e[1].includes(q)).slice(0, 240)
      .map((e) => [e[0], e[1], e[3] === 1])
    : category === 'recent'
      ? recent.map((e) => [e, e, false] as [string, string, boolean])
      : emojis.filter((e) => e[2] === category)
        .map((e) => [e[0], e[1], e[3] === 1]);
  const pick = (emoji: string, supports: boolean) => {
    const final = applySkinTone(emoji, supports, tone);
    rememberEmoji(final);
    setRecent(loadRecentEmojis());
    onPick(final);
  };
  return (
    <div aria-label="Emoji picker" className="border-t border-ink/5 bg-white px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <input value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder="Search emojis…" aria-label="Search emojis by name"
          className="min-h-[44px] min-w-0 flex-1 rounded-full border border-ink/10 px-4 py-2 text-sm outline-none focus:border-accent" />
        <span className="flex items-center gap-0.5" role="group" aria-label="Skin tone">
          {SKIN_TONES.map((t, i) => (
            <button key={i} type="button"
              aria-label={i === 0 ? 'Default skin tone' : `Skin tone ${i}`}
              aria-pressed={toneIdx === i}
              onClick={() => {
                setToneIdx(i);
                try { localStorage.setItem(SKIN_TONE_KEY, String(i)); } catch { /* ignore */ }
              }}
              className={`grid min-h-[36px] min-w-[36px] place-items-center rounded-full text-lg transition active:scale-90 ${toneIdx === i ? 'bg-accent-soft ring-2 ring-accent' : 'hover:bg-paper'}`}>
              {`✋${t}`}
            </button>
          ))}
        </span>
      </div>
      {!q && (
        <div className="mt-2 flex flex-wrap gap-1" role="tablist" aria-label="Emoji categories">
          {EMOJI_CATEGORIES.map((c) => (
            <button key={c.id} type="button" role="tab"
              aria-selected={category === c.id}
              onClick={() => setCategory(c.id)}
              className={`min-h-[36px] rounded-full px-2.5 py-1 text-xs font-semibold transition active:scale-95 ${category === c.id ? 'bg-ink text-paper' : 'border border-ink/10 bg-white hover:border-accent'}`}>
              <span aria-hidden>{c.icon}</span> {c.label}
            </button>
          ))}
        </div>
      )}
      <div className="mt-2 grid max-h-64 grid-cols-8 gap-0.5 overflow-y-auto sm:grid-cols-10"
        role="listbox" aria-label={q ? 'Emoji search results' : 'Emojis'}>
        {shown.map(([emoji, name, supports], i) => (
          <button key={`${emoji}-${i}`} type="button" title={name}
            aria-label={name}
            onClick={() => pick(emoji, supports)}
            className="grid min-h-[40px] place-items-center rounded-xl text-2xl transition hover:scale-125 hover:bg-paper active:scale-95">
            {applySkinTone(emoji, supports, tone)}
          </button>
        ))}
        {shown.length === 0 && (
          <p className="col-span-full py-6 text-center text-sm text-ink/45">
            {category === 'recent' && !q
              ? 'No recent emojis yet — pick one and it will show here.'
              : 'No emojis match — try another search.'}
          </p>
        )}
      </div>
      <p className="mt-1.5 text-[11px] text-ink/40">
        {emojis.length ? `${emojis.length.toLocaleString()} Unicode emojis` : 'Loading emojis…'} · tap to insert ·
        emoji-only messages send big &amp; animated ✨
      </p>
    </div>
  );
}

const EMOJI_CLUSTER_RE = /(\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier})?(?:\u200d\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier})?)*|[\u{1F1E6}-\u{1F1FF}]{2}|[#*0-9]\ufe0f?\u20e3)/gu;

function emojiOnlyClusters(body: string): string[] | null {
  const trimmed = body.trim();
  if (!trimmed) return null;
  const clusters = trimmed.match(EMOJI_CLUSTER_RE) || [];
  const rest = trimmed.replace(EMOJI_CLUSTER_RE, '').trim();
  if (!clusters.length || rest) return null;
  return clusters;
}

/** Message text with live animated emoji; emoji-only = big display. */
function MessageBody({ body }: { body: string }) {
  const only = emojiOnlyClusters(body);
  if (only && only.length <= 3) {
    const size = only.length === 1 ? 'text-6xl' : only.length === 2 ? 'text-5xl' : 'text-4xl';
    return (
      <p className={`${size} leading-tight`} aria-label={body}>
        {only.map((e, i) => (
          <span key={i} aria-hidden className="emoji-big inline-block"
            style={{ animationDelay: `${i * 0.18}s` }}>{e}</span>
        ))}
      </p>
    );
  }
  const parts = body.split(EMOJI_CLUSTER_RE);
  let emojiIdx = 0;
  return (
    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
      {parts.map((part, i) => {
        if (part && /^(?:\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]|[#*0-9]\ufe0f?\u20e3)/u.test(part)
          && emojiOnlyClusters(part)) {
          emojiIdx += 1;
          return (
            <span key={i} className="emoji-live inline-block"
              style={{ animationDelay: `${(emojiIdx % 5) * 0.15}s` }}>{part}</span>
          );
        }
        return <span key={i}>{part}</span>;
      })}
    </p>
  );
}

function insertAtCursor(
  input: HTMLInputElement | null,
  value: string,
  setValue: (v: string) => void,
  insert: string,
) {
  if (!input) { setValue(value + insert); return; }
  const start = input.selectionStart ?? value.length;
  const end = input.selectionEnd ?? value.length;
  const next = value.slice(0, start) + insert + value.slice(end);
  setValue(next.slice(0, 2000));
  window.requestAnimationFrame(() => {
    input.focus();
    const pos = Math.min(start + insert.length, 2000);
    try { input.setSelectionRange(pos, pos); } catch { /* ignore */ }
  });
}

// ------------------------------------------------- group chat (live)
// Create a group (name + emoji), add accepted friends, owner/admin
// manage members, text + built-in GIFs + emoji picker, reactions,
// unread counts, popups, 24-hour auto-delete — same moderation and
// personal-data blocking as 1:1 chat. Report/block stay individual.
interface GroupMember extends SocialUser { role: string }
interface GroupChat {
  id: number; name: string; emoji: string; owner_id: number;
  my_role: string | null; member_count: number;
  members: GroupMember[]; unread_count: number;
  last_message?: string | null; last_message_id?: number | null;
  last_sender_id?: number | null; last_sender_username?: string | null;
  last_at?: number | null; created_at: number;
}
interface GroupMessage extends Message {
  group_id: number;
  sender?: SocialUser | null;
}
const GROUP_EMOJI_CHOICES = ['👥', '🎉', '🔥', '💬', '🌟', '🎮', '📚',
  '🏏', '🎵', '❤️', '😂', '🚀', '🌈', '🍕', '⚽', '🎓', '💼', '🏠'];
const OPEN_GROUP_KEY = 'wersely-open-group';

function GroupsPanel({ me, friends }: { me: SocialUser; friends: SocialUser[] }) {
  const [groups, setGroups] = useState<GroupChat[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [messages, setMessages] = useState<GroupMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState('👥');
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [showMembers, setShowMembers] = useState(false);
  const [showEmoji, setShowEmoji] = useState(false);
  const [showGifs, setShowGifs] = useState(false);
  const [gifs, setGifs] = useState<GifItem[]>([]);
  const [addId, setAddId] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const selected = groups.find((g) => g.id === selectedId) || null;

  const refresh = useCallback(async () => {
    try {
      const data = await api<{ groups: GroupChat[] }>('/api/social/groups');
      setGroups(data.groups);
    } catch { /* quiet */ }
  }, []);

  useEffect(() => {
    refresh();
    const id = window.setInterval(refresh, 5000);
    return () => window.clearInterval(id);
  }, [refresh]);

  // Popup tap opens that group (also after navigating here).
  useEffect(() => {
    const open = (gid: number) => { setSelectedId(gid); setMessages([]); };
    const onOpen = (e: Event) => open((e as CustomEvent<number>).detail);
    window.addEventListener('wersely-open-group', onOpen);
    try {
      const pending = sessionStorage.getItem(OPEN_GROUP_KEY);
      if (pending) {
        sessionStorage.removeItem(OPEN_GROUP_KEY);
        open(Number(pending));
      }
    } catch { /* ignore */ }
    return () => window.removeEventListener('wersely-open-group', onOpen);
  }, []);

  useEffect(() => {
    const w = window as unknown as { __werselyOpenGroupId?: number };
    w.__werselyOpenGroupId = selectedId ?? undefined;
    return () => { w.__werselyOpenGroupId = undefined; };
  }, [selectedId]);

  useEffect(() => {
    if (!selectedId) return;
    let alive = true;
    const load = async () => {
      try {
        const data = await api<{ group: GroupChat; messages: GroupMessage[] }>(
          `/api/social/groups/${selectedId}/messages?limit=200`);
        if (!alive) return;
        setMessages(data.messages.filter(isLiveMessage));
        setGroups((prev) => prev.map(
          (g) => (g.id === data.group.id ? data.group : g)));
      } catch (err) {
        if (alive) {
          setError(err instanceof Error ? err.message : 'Group unavailable.');
          setSelectedId(null);
          refresh();
        }
      }
    };
    load();
    const id = window.setInterval(load, 3000);
    return () => { alive = false; window.clearInterval(id); };
  }, [selectedId, refresh]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  const act = async (fn: () => Promise<{ message?: string; group?: GroupChat }>,
    ok?: string) => {
    setError(''); setNotice('');
    try {
      const data = await fn();
      if (data.group) {
        setGroups((prev) => {
          const rest = prev.filter((g) => g.id !== data.group!.id);
          return [data.group!, ...rest];
        });
      }
      if (ok || data.message) setNotice(ok || data.message || '');
      await refresh();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
      return false;
    }
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    const done = await act(async () => {
      const data = await api<{ group: GroupChat }>('/api/social/groups', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(), emoji, member_ids: Array.from(picked),
        }),
      });
      setSelectedId(data.group.id);
      return data;
    }, 'Group created 🎉');
    if (done) {
      setShowCreate(false); setName(''); setPicked(new Set());
    }
  };

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !draft.trim()) return;
    const text = draft.trim();
    setDraft(''); setError('');
    try {
      const data = await api<{ message: GroupMessage }>(
        `/api/social/groups/${selected.id}/messages`,
        { method: 'POST', body: JSON.stringify({ body: text }) });
      setMessages((prev) => (prev.some((m) => m.id === data.message.id)
        ? prev : [...prev, data.message]));
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Message could not be sent.');
      setDraft(text);
    }
  };

  const sendGif = async (gif: GifItem) => {
    if (!selected) return;
    setError('');
    try {
      const data = await api<{ message: GroupMessage }>(
        `/api/social/groups/${selected.id}/messages`,
        { method: 'POST', body: JSON.stringify({ gif_id: gif.id }) });
      setMessages((prev) => (prev.some((m) => m.id === data.message.id)
        ? prev : [...prev, data.message]));
      setShowGifs(false);
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'GIF could not be sent.');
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
        setError(err instanceof Error ? err.message : 'GIF picker could not load.');
      }
    }
  };

  const react = async (m: GroupMessage, emojiPick: string | null) => {
    if (!selected) return;
    try {
      const r = await api<{ reactions: Reaction[] }>(
        `/api/social/groups/${selected.id}/messages/${m.id}/reactions`,
        emojiPick
          ? { method: 'POST', body: JSON.stringify({ emoji: emojiPick }) }
          : { method: 'DELETE' });
      setMessages((prev) => prev.map(
        (x) => (x.id === m.id ? { ...x, reactions: r.reactions } : x)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reaction failed.');
    }
  };

  const reportSender = async (m: GroupMessage) => {
    await act(() => api('/api/social/report', {
      method: 'POST',
      body: JSON.stringify({
        user_id: m.sender_id, group_message_id: m.id,
        reason: 'Reported from group chat',
      }),
    }), 'Thanks — report saved for review. You can also block this person.');
  };

  const blockSender = async (m: GroupMessage) => {
    const done = await act(
      () => api(`/api/social/friends/${m.sender_id}/block`, { method: 'POST' }),
      'Blocked. Their messages are now hidden from you, including in groups.');
    if (done) {
      setMessages((prev) => prev.filter((x) => x.sender_id !== m.sender_id));
    }
  };

  const myRole = selected?.my_role;
  const canManage = myRole === 'owner' || myRole === 'admin';
  const addable = friends.filter(
    (f) => selected && !selected.members.some((m) => m.id === f.id));

  return (
    <section aria-label="Group chat" className="rounded-2xl border border-ink/5 bg-white p-4 shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-display text-xl font-semibold">
          <span className="emoji-bounce inline-block" aria-hidden>👥</span>{' '}
          Group chat{' '}
          <span className="rounded-full bg-emerald-600 px-2 py-0.5 align-middle text-[10px] font-bold uppercase tracking-wider text-white">
            Live now
          </span>
        </h2>
        <button type="button" className={`${btnDark} ml-auto`}
          onClick={() => setShowCreate((v) => !v)} aria-expanded={showCreate}>
          <Users className="h-3.5 w-3.5" /> New group
        </button>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-ink/55">
        Groups with accepted friends · text, emojis + built-in GIFs ·
        reactions &amp; popups · messages disappear after 24 hours ·
        same safety blocking as 1:1 chat. Voice calls are live
        (audio-only); video calls are coming soon.
      </p>
      {notice && <p role="status" className="mt-2 text-sm font-medium text-accent">{notice}</p>}
      {error && <p role="alert" className="mt-2 text-sm font-medium text-red-700">{error}</p>}

      {showCreate && (
        <form onSubmit={create} className="mt-3 space-y-3 rounded-2xl bg-paper p-4">
          <div className="flex flex-wrap gap-2">
            <input value={name} onChange={(e) => setName(e.target.value)}
              required minLength={2} maxLength={60}
              placeholder="Group name…" aria-label="Group name"
              className="min-h-[44px] min-w-0 flex-1 rounded-full border border-ink/10 bg-white px-4 py-2 text-sm outline-none focus:border-accent" />
            <span className="flex flex-wrap items-center gap-0.5" role="group" aria-label="Group emoji">
              {GROUP_EMOJI_CHOICES.map((e) => (
                <button key={e} type="button" aria-label={`Group emoji ${e}`}
                  aria-pressed={emoji === e} onClick={() => setEmoji(e)}
                  className={`grid min-h-[36px] min-w-[36px] place-items-center rounded-full text-lg transition active:scale-90 ${emoji === e ? 'bg-accent-soft ring-2 ring-accent' : 'hover:bg-white'}`}>
                  {e}
                </button>
              ))}
            </span>
          </div>
          <fieldset>
            <legend className="text-xs font-semibold text-ink/60">
              Add accepted friends ({picked.size} picked)
            </legend>
            {friends.length === 0 ? (
              <p className="mt-1 text-sm text-ink/50">
                Add friends first — groups are friends-only.
              </p>
            ) : (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {friends.map((f) => (
                  <button key={f.id} type="button"
                    aria-pressed={picked.has(f.id)}
                    onClick={() => setPicked((prev) => {
                      const next = new Set(prev);
                      if (next.has(f.id)) next.delete(f.id); else next.add(f.id);
                      return next;
                    })}
                    className={`min-h-[36px] rounded-full px-3 py-1 text-xs font-semibold transition active:scale-95 ${picked.has(f.id) ? 'bg-ink text-paper' : 'border border-ink/15 bg-white hover:border-accent'}`}>
                    {picked.has(f.id) ? '✓ ' : ''}{f.username}
                  </button>
                ))}
              </div>
            )}
          </fieldset>
          <button type="submit" disabled={name.trim().length < 2} className={btnDark}>
            Create group {emoji}
          </button>
        </form>
      )}

      {groups.length === 0 ? (
        <p className="mt-3 text-sm text-ink/50">
          No groups yet — create one and add your friends 🎉
        </p>
      ) : (
        <ul className="mt-3 space-y-2">
          {groups.map((g) => (
            <li key={g.id}>
              <button type="button"
                onClick={() => {
                  setSelectedId(selectedId === g.id ? null : g.id);
                  setMessages([]); setShowMembers(false);
                }}
                aria-expanded={selectedId === g.id}
                className={`flex w-full items-center gap-3 rounded-2xl border px-4 py-3 text-left shadow-card transition active:scale-[0.99] ${selectedId === g.id ? 'border-accent bg-accent-soft/40' : 'border-ink/5 bg-white hover:border-accent/50'}`}>
                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-paper text-2xl" aria-hidden>
                  {g.emoji}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{g.name}</span>
                  <span className="block truncate text-xs text-ink/50">
                    {g.member_count} members
                    {g.last_message
                      ? ` · ${g.last_sender_username || ''}: ${g.last_message}`
                      : ' · say hello 👋'}
                  </span>
                </span>
                {g.unread_count > 0 && selectedId !== g.id && (
                  <span aria-label={`${g.unread_count} unread messages`}
                    className="grid min-h-[24px] min-w-[24px] shrink-0 place-items-center rounded-full bg-accent px-1.5 text-xs font-bold text-white">
                    {g.unread_count > 99 ? '99+' : g.unread_count}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}

      {selected && (
        <div className="wersely-chat mt-3 overflow-hidden rounded-3xl border border-ink/5 bg-white shadow-card">
          <header className="flex flex-wrap items-center gap-2 border-b border-ink/5 px-4 py-3">
            <span className="text-2xl" aria-hidden>{selected.emoji}</span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold">{selected.name}</p>
              <p className="truncate text-xs text-ink/50">
                {selected.members.map((m) => m.username).join(', ')}
              </p>
            </div>
            <button type="button" className={btnLight}
              onClick={() => setShowMembers((v) => !v)} aria-expanded={showMembers}>
              <Users className="h-3.5 w-3.5" /> Members
            </button>
            <button type="button" className={btnLight}
              onClick={async () => {
                const done = await act(
                  () => api(`/api/social/groups/${selected.id}/leave`, { method: 'POST' }));
                if (done) setSelectedId(null);
              }}>
              Leave
            </button>
            {myRole === 'owner' && (
              <button type="button" className={btnLight}
                onClick={async () => {
                  const done = await act(
                    () => api(`/api/social/groups/${selected.id}`, { method: 'DELETE' }),
                    'Group deleted.');
                  if (done) setSelectedId(null);
                }}>
                <Trash2 className="h-3.5 w-3.5" /> Delete group
              </button>
            )}
          </header>

          {showMembers && (
            <div className="space-y-2 border-b border-ink/5 bg-paper/60 px-4 py-3">
              <ul className="space-y-1.5">
                {selected.members.map((m) => (
                  <li key={m.id} className="flex flex-wrap items-center gap-2 text-sm">
                    <UserAvatar user={m} size="h-8 w-8" />
                    <span className="font-medium">{m.username}</span>
                    <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-ink/55">
                      {m.role}
                    </span>
                    {canManage && m.id !== me.id && m.role !== 'owner'
                      && !(myRole === 'admin' && m.role === 'admin') && (
                      <button type="button" className={`${btnLight} ml-auto`}
                        onClick={() => act(() => api(
                          `/api/social/groups/${selected.id}/remove/${m.id}`,
                          { method: 'POST' }), `${m.username} removed.`)}>
                        Remove
                      </button>
                    )}
                    {myRole === 'owner' && m.id !== me.id && m.role !== 'owner' && (
                      <button type="button" className={btnLight}
                        onClick={() => act(() => api(
                          `/api/social/groups/${selected.id}/role`, {
                            method: 'POST',
                            body: JSON.stringify({
                              user_id: m.id,
                              role: m.role === 'admin' ? 'member' : 'admin',
                            }),
                          }))}>
                        {m.role === 'admin' ? 'Make member' : 'Make admin'}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {canManage && (
                <form className="flex flex-wrap gap-2"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!addId) return;
                    const done = await act(() => api(
                      `/api/social/groups/${selected.id}/members`, {
                        method: 'POST',
                        body: JSON.stringify({ user_id: Number(addId) }),
                      }), 'Member added 🎉');
                    if (done) setAddId('');
                  }}>
                  <select value={addId} onChange={(e) => setAddId(e.target.value)}
                    aria-label="Add an accepted friend"
                    className="min-h-[44px] min-w-0 flex-1 rounded-full border border-ink/10 bg-white px-3.5 py-2 text-sm outline-none focus:border-accent">
                    <option value="">Add an accepted friend…</option>
                    {addable.map((f) => (
                      <option key={f.id} value={f.id}>{f.username}</option>
                    ))}
                  </select>
                  <button type="submit" disabled={!addId} className={btnDark}>
                    <UserPlus className="h-3.5 w-3.5" /> Add
                  </button>
                </form>
              )}
              <p className="text-[11px] text-ink/45">
                Only accepted friends can be added. Blocking/reporting is
                individual — a blocked person’s group messages stay hidden
                from you.
              </p>
            </div>
          )}

          <div ref={scrollRef}
            className="chat-shield-list max-h-[420px] space-y-2.5 overflow-y-auto bg-paper/60 px-4 py-4"
            onCopy={(e) => e.preventDefault()}
            onCut={(e) => e.preventDefault()}
            onContextMenu={(e) => e.preventDefault()}
            onDragStart={(e) => e.preventDefault()}>
            {messages.length === 0 && (
              <p className="py-8 text-center text-sm text-ink/45">
                Say hello to the group 👋<br />
                <span className="text-xs">
                  Messages disappear after 24 hours. Text, emojis +
                  built-in GIFs only — offensive content and
                  phone/personal details are blocked automatically.
                </span>
              </p>
            )}
            {messages.map((m) => {
              const mine = m.sender_id === me.id;
              return (
                <div key={m.id} className={`flex gap-2 ${mine ? 'justify-end' : 'justify-start'}`}>
                  {!mine && m.sender && <UserAvatar user={m.sender} size="h-8 w-8" />}
                  <div className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed shadow-card ${mine ? 'rounded-br-md bg-ink text-paper' : 'rounded-bl-md bg-white text-ink'}`}>
                    {!mine && (
                      <p className="mb-0.5 text-xs font-semibold text-accent">
                        {m.sender?.username || 'Member'}
                      </p>
                    )}
                    {m.kind === 'gif' && m.gif ? (
                      <img src={m.gif.url} alt={`${m.gif.title} GIF`}
                        title={m.gif.title} loading="lazy" draggable={false}
                        className="w-52 max-w-full rounded-xl" />
                    ) : (
                      <MessageBody body={m.body} />
                    )}
                    <p className={`mt-1 text-right text-[10px] ${mine ? 'text-paper/50' : 'text-ink/35'}`}>
                      {new Date(m.created_at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                    </p>
                    <ReactionBar reactions={m.reactions} light={mine}
                      onReact={(e) => react(m, e)}
                      onRemove={() => react(m, null)} />
                    {!mine && (
                      <span className="mt-1 flex gap-2 text-[11px] font-semibold">
                        <button type="button" className="text-ink/45 hover:text-accent"
                          onClick={() => reportSender(m)}>
                          <Flag className="mr-0.5 inline h-3 w-3" />Report
                        </button>
                        <button type="button" className="text-ink/45 hover:text-red-700"
                          onClick={() => blockSender(m)}>
                          <Ban className="mr-0.5 inline h-3 w-3" />Block
                        </button>
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {showEmoji && (
            <EmojiPicker onPick={(e) => insertAtCursor(
              inputRef.current, draft, setDraft, e)} />
          )}
          {showGifs && (
            <div className="border-t border-ink/5 bg-white px-4 py-3" aria-label="Group GIF picker">
              <div className="grid max-h-64 grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
                {gifs.map((g) => (
                  <button key={g.id} type="button" onClick={() => sendGif(g)}
                    aria-label={`Send GIF: ${g.title}`} title={g.title}
                    className="overflow-hidden rounded-xl border border-ink/5 transition hover:scale-[1.03] focus:outline-none focus:ring-2 focus:ring-accent">
                    <img src={g.url} alt="" loading="lazy" className="aspect-[4/3] w-full object-cover" />
                    <span className="block truncate px-2 py-1 text-left text-[11px] font-medium text-ink/60">{g.emoji} {g.title}</span>
                  </button>
                ))}
                {gifs.length === 0 && (
                  <p className="col-span-full py-6 text-center text-sm text-ink/45">Loading GIFs…</p>
                )}
              </div>
            </div>
          )}
          <form onSubmit={send} className="flex gap-2 border-t border-ink/5 px-4 py-3">
            <button type="button" aria-expanded={showEmoji}
              aria-label="Open emoji picker"
              onClick={() => { setShowEmoji((v) => !v); setShowGifs(false); }}
              className="grid min-h-[44px] min-w-[44px] shrink-0 place-items-center rounded-full border border-ink/15 bg-white text-xl transition hover:border-accent active:scale-95">
              <span className="emoji-bounce inline-block" aria-hidden>😀</span>
            </button>
            <button type="button" onClick={() => { toggleGifs(); setShowEmoji(false); }}
              aria-expanded={showGifs} aria-label="Open GIF picker"
              className="inline-flex min-h-[44px] shrink-0 items-center rounded-full border border-ink/15 bg-white px-3.5 py-2.5 text-xs font-bold tracking-wide transition hover:border-accent hover:text-accent active:scale-95">
              GIF
            </button>
            <input ref={inputRef} value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={`Message ${selected.name}…`} maxLength={2000}
              aria-label={`Message ${selected.name}`}
              className="min-w-0 flex-1 rounded-full border border-ink/10 px-4 py-2.5 text-sm outline-none focus:border-accent" />
            <button type="submit" disabled={!draft.trim()}
              className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full bg-ink px-4 py-2.5 text-sm font-semibold text-paper transition hover:bg-accent active:scale-95 disabled:opacity-50">
              <Send className="h-4 w-4" /> Send
            </button>
          </form>
        </div>
      )}
    </section>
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
  const [showEmoji, setShowEmoji] = useState(false);
  const chatInputRef = useRef<HTMLInputElement>(null);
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
  const [askUser, setAskUser] = useState<SocialUser | null>(null);
  // Friends page organisation: one calm section at a time instead of
  // every feature stacked in a single long column. Panels stay mounted
  // (hidden) so chat, calls, listen sessions and drafts never reset
  // when switching tabs.
  const [section, setSection] = useState<
    'chats' | 'friends' | 'people' | 'groups' | 'play' | 'more'>('chats');
  const [askText, setAskText] = useState('');
  const [askMsg, setAskMsg] = useState('');
  const [publicQA, setPublicQA] = useState<AnonQuestion[]>([]);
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
        if (!sessionStorage.getItem('wersely-checkin')) {
          sessionStorage.setItem('wersely-checkin', '1');
          void api('/api/social/game/activity', {
            method: 'POST',
            body: JSON.stringify({ kind: 'login',
              tz_offset_minutes: tzOffset(),
              local_hour: new Date().getHours() }),
          }).then(() => window.dispatchEvent(
            new CustomEvent('wersely-game'))).catch(() => {});
        }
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
        // Full latest page each poll so reactions + 24h expiry sync too.
        const data = await api<{ messages: Message[] }>(
          `/api/social/chat/${chatWith.id}?limit=200`);
        if (!alive) return;
        if (data.messages.length) {
          lastIdRef.current = data.messages[data.messages.length - 1].id;
        }
        setMessages(data.messages.filter(isLiveMessage));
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
      if (mode === 'register') {
        window.dispatchEvent(new CustomEvent('wersely:signup'));
      }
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
      setSection('chats');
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
    setSection('chats');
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

  const reactToMessage = async (m: Message, emoji: string | null) => {
    if (!chatWith) return;
    try {
      const r = await api<{ reactions: Reaction[] }>(
        `/api/social/chat/${chatWith.id}/messages/${m.id}/reactions`,
        emoji ? { method: 'POST', body: JSON.stringify({ emoji }) }
          : { method: 'DELETE' });
      setMessages((prev) => prev.map(
        (x) => (x.id === m.id ? { ...x, reactions: r.reactions } : x)));
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Reaction failed.');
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

      <details className="group mt-5 rounded-2xl border border-emerald-200 bg-emerald-50/80 px-4 py-3 text-sm text-emerald-900">
        <summary className="flex cursor-pointer list-none items-center gap-2.5 font-semibold [&::-webkit-details-marker]:hidden">
          <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-700" />
          <span className="min-w-0 flex-1">Safe by design — blocked before delivery,
            messages disappear after 24 hours, voice calls live.</span>
          <span className="shrink-0 text-xs font-semibold text-emerald-800 underline">
            <span className="group-open:hidden">How it works</span>
            <span className="hidden group-open:inline">Hide</span>
          </span>
        </summary>
        <p className="mt-2.5 leading-relaxed">
          <strong>Safe by design:</strong> offensive content, phone numbers (any region),
          emails, bank/OTP/ID details and illegal activity are detected on the server and
          blocked before delivery. Repeat violations pause chat. <strong>Messages
          disappear after 24 hours</strong> — deleted 24 hours after sending, for
          both people (screenshots can’t be recalled). Want to connect elsewhere?
          Use <strong>Exchange socials</strong> in chat — handles are shared only if both
          of you agree. Accepted friends can also make <strong>audio-only voice
          calls</strong> — peer-to-peer, never recorded or monitored by Wersely.
          Plus reactions, listen-together original tracks, streaks/coins/
          badges, a daily hard puzzle, anonymous compliments &amp; question
          box, a 24-hour confessions wall, and team workspaces (no document
          storage). Automated filtering isn’t perfect, so block &amp; report are always
          one tap away. <strong>Wersely cannot guarantee</strong> any user’s identity,
          behaviour or safety, on or off Wersely — you are responsible for your
          own actions and decisions when socialising (who you accept, what you
          share, any off-platform contact). Never share phone, password, OTP,
          money or address; block &amp; report if anything feels wrong. <button type="button" onClick={() => document.getElementById('community-rules')?.scrollIntoView({ behavior: 'smooth' })} className="font-semibold underline">Community Rules</button>
        </p>
      </details>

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
                autoComplete="username" placeholder="e.g. alex"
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
          <div className="mt-5 text-left">
            <GamePanel me={null} />
          </div>
          <p className="mt-3 text-center">
            <button type="button" onClick={() => setShowReset(true)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-ink/50 transition hover:text-red-600">
              <RotateCcw className="h-3.5 w-3.5" /> Reset this device
            </button>
          </p>
        </section>
      ) : (
        <div className="mt-5">
          <nav aria-label="Friends sections" role="tablist"
            className="sticky top-16 z-30 -mx-1 overflow-x-auto px-1 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <div className="flex min-w-max gap-1 rounded-full border border-ink/10 bg-white/90 p-1 shadow-card backdrop-blur">
              {([
                ['chats', '💬', 'Chats'],
                ['friends', '🤝', 'Friends'],
                ['people', '👋', 'People'],
                ['groups', '👥', 'Groups'],
                ['play', '🎮', 'Play'],
                ['more', '⚙️', 'More'],
              ] as const).map(([id, icon, label]) => (
                <button key={id} type="button" role="tab"
                  aria-selected={section === id}
                  onClick={() => setSection(id)}
                  className={`relative inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold transition active:scale-95 ${
                    section === id
                      ? 'bg-ink text-paper shadow'
                      : 'text-ink/55 hover:bg-paper hover:text-ink'}`}>
                  <span aria-hidden>{icon}</span> {label}
                  {id === 'friends' && incoming.length > 0 && (
                    <span aria-label={`${incoming.length} friend requests`}
                      className="grid h-5 min-w-5 place-items-center rounded-full bg-accent px-1 text-[11px] font-bold text-white">
                      {incoming.length}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </nav>
          <p className="mt-2 px-1 text-xs text-ink/45" aria-live="polite">
            {section === 'chats' && 'Your conversations — unlimited, gone after 24 hours.'}
            {section === 'friends' && 'Requests, friends and blocked people, in one place.'}
            {section === 'people' && 'Find people open to friends, from any region.'}
            {section === 'groups' && 'Group chats and team workspaces.'}
            {section === 'play' && 'Streaks, coins, puzzle, compliments, questions and confessions.'}
            {section === 'more' && 'Your profile, alerts, reviews and account choices.'}
          </p>

          <div className={section === 'chats'
            ? 'mt-3 grid items-start gap-4 lg:grid-cols-[0.85fr_1.15fr]'
            : 'mt-3'}>
          <div className={`min-w-0 space-y-4 ${
            section === 'play' ? 'mx-auto w-full max-w-5xl'
            : section === 'chats' ? '' : 'mx-auto w-full max-w-3xl'}`}>

            <div hidden={section !== 'chats'}>
              <section aria-label="Your chats"
                className="rounded-2xl border border-ink/5 bg-white p-4 shadow-card">
                <h2 className="font-display text-lg font-semibold">Chats</h2>
                {incoming.length > 0 && (
                  <button type="button" onClick={() => setSection('friends')}
                    className="mt-2.5 flex w-full items-center gap-2 rounded-xl bg-accent-soft/60 px-3.5 py-2.5 text-left text-sm font-semibold text-ink/80 transition hover:bg-accent-soft">
                    🤝 {incoming.length} friend {incoming.length === 1 ? 'request' : 'requests'} waiting
                    <span className="ml-auto" aria-hidden>›</span>
                  </button>
                )}
                {friends.length === 0 ? (
                  <div className="mt-2.5 text-sm leading-relaxed text-ink/55">
                    <p>No chats yet — add a friend first, chat opens once they accept.</p>
                    <button type="button" className={`${btnDark} mt-3`}
                      onClick={() => setSection('people')}>
                      <UserPlus className="h-3.5 w-3.5" /> Find people
                    </button>
                  </div>
                ) : (
                  <ul className="mt-2.5 space-y-1.5">
                    {friends.map((u) => (
                      <li key={u.id}>
                        <button type="button" onClick={() => openChat(u)}
                          aria-current={chatWith?.id === u.id || undefined}
                          className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition active:scale-[0.99] ${
                            chatWith?.id === u.id
                              ? 'bg-ink text-paper shadow'
                              : 'hover:bg-paper'}`}>
                          <UserAvatar user={u} size="h-10 w-10" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-semibold">{u.username}</span>
                            <span className={`block truncate text-xs ${
                              chatWith?.id === u.id ? 'text-paper/60' : 'text-ink/45'}`}>
                              {u.bio || 'Tap to chat · voice call inside'}
                            </span>
                          </span>
                          <MessageCircle className="h-4 w-4 shrink-0 opacity-50" aria-hidden />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <button type="button" onClick={() => setSection('groups')}
                  className="mt-3 flex w-full items-center gap-2 rounded-xl border border-dashed border-ink/15 px-3.5 py-2.5 text-left text-sm font-semibold text-ink/65 transition hover:border-accent hover:text-ink">
                  👥 Group chats &amp; teams <span className="ml-auto" aria-hidden>›</span>
                </button>
              </section>
            </div>

            <div hidden={section !== 'more'}>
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
                  <AnimatedDpToggle />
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
            </section>

            </div>

            <div hidden={section !== 'groups'} className="space-y-4">
              <GroupsPanel me={me} friends={friends} />
              <TeamsPanel me={me} />
            </div>

            <div hidden={section !== 'play'}
              className="grid items-start gap-4 md:grid-cols-2">
              <GamePanel me={me} />
              <PuzzlePanel />
              <ComplimentsPanel friends={friends} />
              <QuestionsPanel me={me} onMe={setMe} />
              <ConfessionsPanel />
            </div>

            <div hidden={section !== 'more'} className="space-y-4">
              <section aria-label="Reviews"
                className="rounded-2xl border border-ink/5 bg-white p-4 shadow-card">
                <h2 className="font-display text-lg font-semibold">⭐ Reviews</h2>
                <p className="mt-1 text-sm leading-relaxed text-ink/55">
                  Real reviews from signed-in users live on the homepage —
                  read them, or leave your own honest one.
                </p>
                <a href="#/" className={`${btnDark} mt-3 inline-flex`}>
                  Read / write a review
                </a>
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
            </div>

            <div hidden={section !== 'people'} className="space-y-4">
              <section aria-label="Search people by username"
                className="rounded-2xl border border-ink/5 bg-white p-4 shadow-card">
                <h2 className="font-display text-lg font-semibold">Find by username</h2>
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
                        {u.anon_questions_open && (
                          <button type="button" className={btnLight}
                            onClick={() => { setAskUser(u); setAskText(''); setAskMsg(''); setPublicQA([]); }}>
                            ❓ Ask anonymously
                          </button>
                        )}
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

            </div>

            <div hidden={section !== 'friends'} className="space-y-4">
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
          </div>

          <section aria-label="Chat" hidden={section !== 'chats'}
            className={`wersely-chat min-h-[480px] flex-col overflow-hidden rounded-3xl border border-ink/5 bg-white shadow-card lg:sticky lg:top-32 lg:max-h-[calc(100dvh-9rem)] ${
              section === 'chats' ? 'flex' : 'hidden'}`}>
            {chatWith ? (
              <>
                <header className="flex items-center gap-3 border-b border-ink/5 px-5 py-4">
                  <UserAvatar user={chatWith} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{chatWith.username}</p>
                    <p className="text-xs text-ink/50">Unlimited messages · disappear after 24 hours · voice calls live (audio-only, friends-only) · video calls coming soon</p>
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
                <ListenPanel chatWith={chatWith} me={me} />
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
                            <MessageBody body={m.body} />
                          )}
                          <p className={`mt-1 text-right text-[10px] ${mine ? 'text-paper/50' : 'text-ink/35'}`}>
                            {new Date(m.created_at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                          </p>
                          <ReactionBar reactions={m.reactions} light={mine}
                            onReact={(e) => reactToMessage(m, e)}
                            onRemove={() => reactToMessage(m, null)} />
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
                {showEmoji && (
                  <EmojiPicker onPick={(e) => insertAtCursor(
                    chatInputRef.current, draft, setDraft, e)} />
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
                  <button type="button" aria-expanded={showEmoji}
                    aria-label="Open emoji picker"
                    onClick={() => { setShowEmoji((v) => !v); setShowGifs(false); }}
                    className="grid min-h-[44px] min-w-[44px] shrink-0 place-items-center rounded-full border border-ink/15 bg-white text-xl transition hover:border-accent active:scale-95">
                    <span className="emoji-bounce inline-block" aria-hidden>😀</span>
                  </button>
                  <button type="button" onClick={() => { toggleGifs(); setShowEmoji(false); }} aria-expanded={showGifs}
                    aria-label="Open GIF picker"
                    className="inline-flex min-h-[44px] shrink-0 items-center rounded-full border border-ink/15 bg-white px-3.5 py-2.5 text-xs font-bold tracking-wide transition hover:border-accent hover:text-accent active:scale-95">
                    GIF
                  </button>
                  <input ref={chatInputRef} value={draft} onChange={(e) => setDraft(e.target.value)}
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
        </div>
      )}
    
      {askUser && me && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-ink/60 p-5 backdrop-blur-sm"
          role="dialog" aria-modal="true"
          aria-label={`Ask ${askUser.username} anonymously`}>
          <div className="celebration-pop w-full max-w-md rounded-3xl bg-[#FAF6EF] p-7 shadow-lift">
            <p className="text-center text-5xl" aria-hidden>❓</p>
            <h2 className="mt-3 text-center font-display text-2xl font-semibold tracking-tight">
              Ask {askUser.username} anonymously
            </h2>
            <p className="mt-2 text-center text-xs leading-relaxed text-ink/60">
              They see the question, never your name. Your account is stored
              server-side only so abuse can be reported/blocked. No phone
              numbers, offensive or illegal content — filtered automatically.
            </p>
            <textarea value={askText} maxLength={500} rows={3}
              onChange={(e) => setAskText(e.target.value)}
              placeholder="Your anonymous question…"
              aria-label="Your anonymous question"
              className="mt-4 w-full resize-none rounded-xl border border-ink/10 bg-white px-3.5 py-2.5 text-sm outline-none focus:border-accent" />
            {askMsg && <p role="status" className="mt-2 text-sm font-medium text-accent">{askMsg}</p>}
            <div className="mt-4 flex gap-2">
              <button type="button" disabled={askText.trim().length < 3}
                className="min-h-[44px] flex-1 rounded-full bg-ink py-2.5 text-sm font-semibold text-paper transition hover:bg-accent active:scale-95 disabled:opacity-50"
                onClick={async () => {
                  try {
                    const r = await api<{ message: string }>(
                      `/api/social/questions/${askUser.id}`, {
                        method: 'POST',
                        body: JSON.stringify({ question: askText.trim() }),
                      });
                    setAskMsg(r.message); setAskText('');
                  } catch (err) {
                    setAskMsg(err instanceof Error ? err.message : 'Could not send.');
                  }
                }}>
                Send anonymously
              </button>
              <button type="button"
                className="min-h-[44px] flex-1 rounded-full border border-ink/15 bg-white py-2.5 text-sm font-semibold transition hover:border-ink/40 active:scale-95"
                onClick={() => setAskUser(null)}>
                Close
              </button>
            </div>
            <button type="button" className={`${btnLight} mt-3`}
              onClick={async () => {
                try {
                  const d = await api<{ questions: AnonQuestion[] }>(
                    `/api/social/questions/user/${askUser.id}`);
                  setPublicQA(d.questions);
                  if (!d.questions.length) {
                    setAskMsg('No public answers yet.');
                  }
                } catch { setAskMsg('Could not load answers.'); }
              }}>
              See their public answers
            </button>
            <ul className="mt-3 space-y-2">
              {publicQA.map((q) => (
                <li key={q.id} className="rounded-2xl bg-white px-3.5 py-2.5 text-sm">
                  <strong>Anonymous:</strong> {q.question}
                  <span className="block text-ink/65">💬 {q.answer}</span>
                </li>
              ))}
            </ul>
          </div>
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
