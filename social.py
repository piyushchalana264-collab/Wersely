"""Wersely Social: optional free profiles, friend requests, moderated chat.

PDF tools never require an account. Social is opt-in and free: create a
Wersely Social profile with just a username + password (no email, no
lengthy signup), optionally add a short bio, and choose whether you are
"open to add friends". The username is chosen once and is PERMANENT: there
is deliberately no username-change endpoint (PATCH /me rejects a different
username), reserved/impersonating names are refused at creation, and names
that differ from an existing one only by punctuation are rejected as
confusingly similar. All other profile information is asked once at setup
and afterwards edited only via profile/settings — never re-asked. (discoverable in the People directory and able to
receive friend requests) or hidden. Chat opens only after a request is
accepted. Chat is text + built-in picker GIFs only: attachments of any
kind (files, images, videos, documents, arbitrary GIF/media URLs, data
URLs, base64 blobs) are rejected server-side; GIFs must be catalog ids
from app/gifs.py (original Wersely animated assets, no external service). Messages are UNLIMITED per day; the only limit is a short
anti-spam burst cap (per minute, configurable). Messages disappear after
24 hours: every text/GIF message is deleted from the live database 24
hours after it was sent, for both people (friends and accounts remain;
report/moderation metadata is kept without the deleted message text).
Bio and open status are public only by the user's own choice; gender is
private and never exposed.

Moderation is server-side and happens BEFORE delivery: a message that
matches the safety filter is never stored as a message and never reaches
the other person. The filter covers offensive language, personal data
(phone numbers in any regional format, emails, off-platform handles,
bank/card/OTP details, government IDs, precise addresses) and illegal or
harmful solicitation (drugs, weapons, fraud, hacking, fake documents,
gambling promotion, extremist praise). Sexual content involving minors is
zero-tolerance: immediate long mute + an auto-flagged report for review.
Self-harm messages are blocked with a supportive help message (no strike).
Each other blocked attempt is a strike; 3 strikes = a temporary mute
(escalating). Automated filtering is not perfect and catches neither
everything nor only the guilty — block and report are always available,
the UI says so, and no legal-compliance claim is made. See the Community
Rules (GET /api/social/rules) and README "Chat safety & admin".

Storage: SQLite at WERSELY_DB_PATH (default ./data/wersely.db). On hosts
with an ephemeral disk (e.g. Render free plan) accounts/chats reset when
the service redeploys or restarts — see README. The schema is plain SQL
and ports to Postgres with minimal changes.

Voice calls are WebRTC audio-only and peer-to-peer between accepted
friends: this server relays only signaling (offer/answer/ICE) after
auth + friendship + block checks, keeps it in memory only, and purges
it when the call ends or ringing expires (45s default). Audio is never
recorded, monitored or stored by Wersely. Blocked users cannot call.

Account deletion is self-service and permanent: after password +
explicit confirmation, the account row and every dependent social record
(sessions, friendships/requests, blocks, messages sent or received,
consent exchanges, reports involving the account, moderation log/strikes)
are cascade-deleted from the live database in one transaction. The
username is then available again, so a returning person starts completely
fresh. Copies outside the live database (host backups/snapshots, other
people's screenshots, handles already exchanged) cannot be recalled by
the app — the Privacy note says this plainly.
"""
from __future__ import annotations

import hashlib
import hmac
import os
import re
import secrets
import sqlite3
import threading
import time
import unicodedata
from collections import defaultdict, deque
from pathlib import Path

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field

from .gifs import GIF_BY_ID, GIF_CATALOG, GIF_CATEGORIES, render_gif_svg

DB_PATH = os.getenv("WERSELY_DB_PATH", "data/wersely.db")
BURST_PER_MINUTE = int(os.getenv("SOCIAL_BURST_PER_MINUTE", "30"))
SESSION_DAYS = int(os.getenv("SOCIAL_SESSION_DAYS", "30"))
MUTE_DURATIONS = [3600, 86400, 7 * 86400]  # 1h, 24h, 7d (escalating)
SEVERE_MUTE_SECONDS = int(os.getenv("SOCIAL_SEVERE_MUTE_DAYS", "30")) * 86400
TERMS_VERSION = "2026-12-18.6"
MESSAGE_TTL_SECONDS = 24 * 3600  # messages disappear after 24 hours
MESSAGE_CLEANUP_SECONDS = int(
    os.getenv("SOCIAL_MESSAGE_CLEANUP_SECONDS", "3600"))
EXCHANGE_COOLDOWN_SECONDS = int(
    os.getenv("SOCIAL_EXCHANGE_COOLDOWN_HOURS", "24")) * 3600
# Phone-linked messengers are deliberately excluded: handles only, never
# phone numbers. WhatsApp/Telegram/Signal stay blocked in free chat too.
EXCHANGE_PLATFORMS = {"Instagram", "X", "YouTube", "LinkedIn", "Facebook",
                      "Snapchat", "Discord", "GitHub"}
# Voice calls (WebRTC, audio-only, peer-to-peer). The server only relays
# signaling (SDP offer/answer + ICE candidates) between accepted friends;
# audio flows directly between the two browsers (or via a TURN relay the
# owner configures) and is NEVER recorded, monitored or stored. Signaling
# state is in-memory only and purged when a call ends/expires, so no call
# history or metadata is persisted. Single-instance note: in-memory
# signaling assumes one server process (the shipped Docker/Render setup);
# multi-replica deployments need sticky sessions or a shared signaling bus.
CALL_RING_SECONDS = int(os.getenv("SOCIAL_CALL_RING_SECONDS", "45"))
CALL_MAX_SECONDS = int(os.getenv("SOCIAL_CALL_MAX_SECONDS", str(4 * 3600)))
CALLS_PER_10_MINUTES = int(os.getenv("SOCIAL_CALLS_PER_10_MINUTES", "6"))
CALL_SIGNAL_PER_MINUTE = int(os.getenv("SOCIAL_CALL_SIGNAL_PER_MINUTE", "600"))
_CALL_TERMINAL_KEEP_SECONDS = 120
_calls: dict[str, dict] = {}
_calls_lock = threading.Lock()
_call_starts: dict[int, deque] = defaultdict(deque)
_call_signal_hits: dict[int, deque] = defaultdict(deque)


def _call_gc(now: float | None = None) -> None:
    """Expire ringing calls, cap call length, purge terminal signaling.
    Caller must hold _calls_lock."""
    now = time.time() if now is None else now
    for call_id in list(_calls):
        call = _calls[call_id]
        if call["status"] == "ringing" and now >= call["expires_at"]:
            call["status"] = "expired"
            call["ended_at"] = now
            call["offer"] = call["answer"] = None
            call["ice"] = {}
        elif (call["status"] == "active" and call["answered_at"]
              and now - call["answered_at"] > CALL_MAX_SECONDS):
            call["status"] = "ended"
            call["ended_at"] = now
            call["offer"] = call["answer"] = None
            call["ice"] = {}
        if (call["status"] in ("declined", "ended", "expired")
                and call["ended_at"]
                and now - call["ended_at"] > _CALL_TERMINAL_KEEP_SECONDS):
            del _calls[call_id]


def _end_call_record(call: dict, status: str, now: float) -> None:
    call["status"] = status
    call["ended_at"] = now
    # SDP/ICE can contain network addresses — erase as soon as the call
    # is over; only a short-lived status tombstone remains so the other
    # side's poll can learn the outcome.
    call["offer"] = call["answer"] = None
    call["ice"] = {}


def _purge_user_calls(user_id: int) -> None:
    """Account deletion: erase every signaling record involving the user."""
    with _calls_lock:
        for call_id in [cid for cid, c in _calls.items()
                        if user_id in (c["caller_id"], c["callee_id"])]:
            del _calls[call_id]
        _call_starts.pop(user_id, None)
        _call_signal_hits.pop(user_id, None)


def _end_calls_between(a: int, b: int) -> None:
    """Blocking someone immediately ends any ringing/active call."""
    now = time.time()
    with _calls_lock:
        _call_gc(now)
        for call in _calls.values():
            if {call["caller_id"], call["callee_id"]} == {a, b} and \
                    call["status"] in ("ringing", "active"):
                _end_call_record(call, "ended", now)

router = APIRouter(prefix="/api/social", tags=["social"])
_init_lock = threading.Lock()
_initialized = False
_cleanup_lock = threading.Lock()
_cleanup_started = False


def _purge_expired_messages(conn: sqlite3.Connection,
                            now: float | None = None) -> int:
    """Delete messages sent 24+ hours ago. Report rows survive as
    metadata (who/when/reason) with message_id cleared, so no deleted
    message text is retained. Returns how many messages were purged."""
    cutoff = (time.time() if now is None else now) - MESSAGE_TTL_SECONDS
    conn.execute(
        "UPDATE reports SET message_id = NULL WHERE message_id IN "
        "(SELECT id FROM messages WHERE created_at <= ?)", (cutoff,))
    # Confessions auto-delete after 24 hours too.
    conn.execute(
        "DELETE FROM confession_reactions WHERE confession_id IN "
        "(SELECT id FROM confessions WHERE created_at <= ?)", (cutoff,))
    conn.execute(
        "DELETE FROM confession_reports WHERE confession_id IN "
        "(SELECT id FROM confessions WHERE created_at <= ?)", (cutoff,))
    conn.execute("DELETE FROM confessions WHERE created_at <= ?",
                 (cutoff,))
    # Group messages + reactions auto-delete after 24 hours too.
    _tables = {r[0] for r in conn.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table'")}
    if "group_messages" in _tables:
        if "reports" in _tables and "group_message_id" in {
                r[1] for r in conn.execute("PRAGMA table_info(reports)")}:
            conn.execute(
                "UPDATE reports SET group_message_id = NULL WHERE"
                " group_message_id IN (SELECT id FROM group_messages"
                " WHERE created_at <= ?)", (cutoff,))
        conn.execute(
            "DELETE FROM group_reactions WHERE group_message_id IN"
            " (SELECT id FROM group_messages WHERE created_at <= ?)",
            (cutoff,))
        conn.execute("DELETE FROM group_messages WHERE created_at <= ?",
                     (cutoff,))
    # Reactions expire with their message (24h), always.
    conn.execute(
        "DELETE FROM message_reactions WHERE message_id IN "
        "(SELECT id FROM messages WHERE created_at <= ?)", (cutoff,))
    cur = conn.execute(
        "DELETE FROM messages WHERE created_at <= ?", (cutoff,))
    conn.commit()
    if cur.rowcount:
        # Truncate the WAL so purged text does not linger in it.
        try:
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        except sqlite3.Error:
            pass
    return cur.rowcount


def _message_cleanup_loop() -> None:
    while True:
        time.sleep(MESSAGE_CLEANUP_SECONDS)
        try:
            _db().close()  # opening the DB purges expired messages
        except Exception:
            pass  # lazy purge on the next social request still applies


def _start_message_cleanup() -> None:
    global _cleanup_started
    if MESSAGE_CLEANUP_SECONDS <= 0:
        return
    with _cleanup_lock:
        if _cleanup_started:
            return
        _cleanup_started = True
    threading.Thread(target=_message_cleanup_loop, daemon=True,
                     name="wersely-message-cleanup").start()


def _db() -> sqlite3.Connection:
    global _initialized
    path = Path(DB_PATH)
    if str(path) != ":memory:":
        path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA secure_delete=ON")
    with _init_lock:
        if not _initialized:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    password_hash TEXT NOT NULL,
                    region TEXT NOT NULL DEFAULT 'Global',
                    dp_sticker TEXT,
                    strikes INTEGER NOT NULL DEFAULT 0,
                    mute_count INTEGER NOT NULL DEFAULT 0,
                    muted_until REAL NOT NULL DEFAULT 0,
                    created_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS sessions (
                    token_hash TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL REFERENCES users(id),
                    expires_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS friendships (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_low INTEGER NOT NULL REFERENCES users(id),
                    user_high INTEGER NOT NULL REFERENCES users(id),
                    requester_id INTEGER NOT NULL REFERENCES users(id),
                    status TEXT NOT NULL DEFAULT 'pending',
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL,
                    UNIQUE(user_low, user_high)
                );
                CREATE TABLE IF NOT EXISTS blocks (
                    blocker_id INTEGER NOT NULL REFERENCES users(id),
                    blocked_id INTEGER NOT NULL REFERENCES users(id),
                    created_at REAL NOT NULL,
                    PRIMARY KEY (blocker_id, blocked_id)
                );
                CREATE TABLE IF NOT EXISTS messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    sender_id INTEGER NOT NULL REFERENCES users(id),
                    recipient_id INTEGER NOT NULL REFERENCES users(id),
                    body TEXT NOT NULL,
                    kind TEXT NOT NULL DEFAULT 'text',
                    gif_id TEXT,
                    created_at REAL NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_messages_pair
                    ON messages(sender_id, recipient_id, id);
                CREATE INDEX IF NOT EXISTS idx_messages_created
                    ON messages(created_at);
                CREATE TABLE IF NOT EXISTS reports (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    reporter_id INTEGER NOT NULL REFERENCES users(id),
                    reported_id INTEGER NOT NULL REFERENCES users(id),
                    message_id INTEGER,
                    reason TEXT NOT NULL DEFAULT '',
                    created_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS moderation_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES users(id),
                    category TEXT NOT NULL,
                    created_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS social_exchanges (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    requester_id INTEGER NOT NULL REFERENCES users(id),
                    recipient_id INTEGER NOT NULL REFERENCES users(id),
                    platform TEXT NOT NULL,
                    requester_handle TEXT,
                    recipient_handle TEXT,
                    status TEXT NOT NULL DEFAULT 'pending',
                    terms_version TEXT NOT NULL,
                    requester_consented_at REAL,
                    recipient_consented_at REAL,
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_exchanges_pair
                    ON social_exchanges(requester_id, recipient_id, id);
                CREATE TABLE IF NOT EXISTS message_reactions (
                    message_id INTEGER NOT NULL REFERENCES messages(id),
                    user_id INTEGER NOT NULL REFERENCES users(id),
                    emoji TEXT NOT NULL,
                    created_at REAL NOT NULL,
                    PRIMARY KEY (message_id, user_id)
                );
                CREATE TABLE IF NOT EXISTS anon_questions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    owner_id INTEGER NOT NULL REFERENCES users(id),
                    asker_id INTEGER NOT NULL REFERENCES users(id),
                    question TEXT NOT NULL,
                    answer TEXT,
                    status TEXT NOT NULL DEFAULT 'pending',
                    reported INTEGER NOT NULL DEFAULT 0,
                    created_at REAL NOT NULL,
                    answered_at REAL
                );
                CREATE INDEX IF NOT EXISTS idx_anon_owner
                    ON anon_questions(owner_id, status, id);
                CREATE TABLE IF NOT EXISTS gamification (
                    user_id INTEGER PRIMARY KEY REFERENCES users(id),
                    coins INTEGER NOT NULL DEFAULT 0,
                    streak_days INTEGER NOT NULL DEFAULT 0,
                    last_active_date TEXT,
                    total_merges INTEGER NOT NULL DEFAULT 0,
                    total_tools INTEGER NOT NULL DEFAULT 0,
                    spins INTEGER NOT NULL DEFAULT 0,
                    last_spin_date TEXT,
                    unlocked_items TEXT NOT NULL DEFAULT '[]',
                    updated_at REAL NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS game_events (
                    user_id INTEGER NOT NULL REFERENCES users(id),
                    kind TEXT NOT NULL,
                    day TEXT NOT NULL,
                    count INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (user_id, kind, day)
                );
                CREATE TABLE IF NOT EXISTS puzzle_attempts (
                    user_id INTEGER NOT NULL REFERENCES users(id),
                    day TEXT NOT NULL,
                    puzzle_id INTEGER NOT NULL,
                    started_at REAL NOT NULL,
                    answered_at REAL,
                    correct INTEGER NOT NULL DEFAULT 0,
                    elapsed_seconds INTEGER,
                    points INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (user_id, day)
                );
                CREATE TABLE IF NOT EXISTS compliments (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    sender_id INTEGER NOT NULL REFERENCES users(id),
                    receiver_id INTEGER NOT NULL REFERENCES users(id),
                    text TEXT NOT NULL,
                    day TEXT NOT NULL,
                    created_at REAL NOT NULL,
                    seen_at REAL,
                    UNIQUE(sender_id, receiver_id, day)
                );
                CREATE TABLE IF NOT EXISTS teams (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    owner_id INTEGER NOT NULL REFERENCES users(id),
                    created_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS team_members (
                    team_id INTEGER NOT NULL REFERENCES teams(id),
                    user_id INTEGER NOT NULL REFERENCES users(id),
                    role TEXT NOT NULL DEFAULT 'member',
                    status TEXT NOT NULL DEFAULT 'invited',
                    joined_at REAL,
                    PRIMARY KEY (team_id, user_id)
                );
                CREATE TABLE IF NOT EXISTS team_announcements (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    team_id INTEGER NOT NULL REFERENCES teams(id),
                    author_id INTEGER NOT NULL REFERENCES users(id),
                    text TEXT NOT NULL,
                    created_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS team_events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    team_id INTEGER NOT NULL REFERENCES teams(id),
                    actor_id INTEGER NOT NULL REFERENCES users(id),
                    kind TEXT NOT NULL,
                    detail TEXT NOT NULL DEFAULT '',
                    created_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS confessions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    author_id INTEGER NOT NULL REFERENCES users(id),
                    text TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'live',
                    created_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS confession_reactions (
                    confession_id INTEGER NOT NULL
                        REFERENCES confessions(id),
                    user_id INTEGER NOT NULL REFERENCES users(id),
                    emoji TEXT NOT NULL,
                    created_at REAL NOT NULL,
                    PRIMARY KEY (confession_id, user_id)
                );
                CREATE TABLE IF NOT EXISTS confession_reports (
                    confession_id INTEGER NOT NULL
                        REFERENCES confessions(id),
                    reporter_id INTEGER NOT NULL REFERENCES users(id),
                    created_at REAL NOT NULL,
                    PRIMARY KEY (confession_id, reporter_id)
                );
                CREATE TABLE IF NOT EXISTS feature_interest (
                    feature_id TEXT NOT NULL,
                    identity TEXT NOT NULL,
                    created_at REAL NOT NULL,
                    PRIMARY KEY (feature_id, identity)
                );
                CREATE TABLE IF NOT EXISTS group_chats (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    emoji TEXT NOT NULL DEFAULT '👥',
                    owner_id INTEGER NOT NULL REFERENCES users(id),
                    created_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS group_members (
                    group_id INTEGER NOT NULL REFERENCES group_chats(id),
                    user_id INTEGER NOT NULL REFERENCES users(id),
                    role TEXT NOT NULL DEFAULT 'member',
                    joined_at REAL NOT NULL,
                    PRIMARY KEY (group_id, user_id)
                );
                CREATE TABLE IF NOT EXISTS group_messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    group_id INTEGER NOT NULL REFERENCES group_chats(id),
                    sender_id INTEGER NOT NULL REFERENCES users(id),
                    body TEXT NOT NULL,
                    kind TEXT NOT NULL DEFAULT 'text',
                    gif_id TEXT,
                    created_at REAL NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_group_messages_group
                    ON group_messages(group_id, id);
                CREATE INDEX IF NOT EXISTS idx_group_messages_created
                    ON group_messages(created_at);
                CREATE TABLE IF NOT EXISTS group_reactions (
                    group_message_id INTEGER NOT NULL
                        REFERENCES group_messages(id),
                    user_id INTEGER NOT NULL REFERENCES users(id),
                    emoji TEXT NOT NULL,
                    created_at REAL NOT NULL,
                    PRIMARY KEY (group_message_id, user_id)
                );
                CREATE TABLE IF NOT EXISTS group_reads (
                    group_id INTEGER NOT NULL REFERENCES group_chats(id),
                    user_id INTEGER NOT NULL REFERENCES users(id),
                    last_read_message_id INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (group_id, user_id)
                );
                CREATE TABLE IF NOT EXISTS subscriptions (
                    user_id INTEGER PRIMARY KEY REFERENCES users(id),
                    tier TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'active',
                    current_period_end REAL,
                    cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
                    updated_at REAL NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS payments (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES users(id),
                    tier TEXT NOT NULL,
                    amount_paise INTEGER NOT NULL,
                    currency TEXT NOT NULL DEFAULT 'INR',
                    razorpay_order_id TEXT NOT NULL UNIQUE,
                    razorpay_payment_id TEXT,
                    status TEXT NOT NULL DEFAULT 'created',
                    receipt_no TEXT,
                    created_at REAL NOT NULL,
                    paid_at REAL
                );
                CREATE TABLE IF NOT EXISTS webhook_events (
                    event_id TEXT PRIMARY KEY,
                    event_type TEXT NOT NULL,
                    created_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS user_badges (
                    user_id INTEGER NOT NULL REFERENCES users(id),
                    badge_id TEXT NOT NULL,
                    earned_at REAL NOT NULL,
                    PRIMARY KEY (user_id, badge_id)
                );
                CREATE TABLE IF NOT EXISTS reviews (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
                    rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
                    text TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'live',
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_reviews_status_created
                    ON reviews(status, created_at DESC);
                CREATE TABLE IF NOT EXISTS review_helpful (
                    review_id INTEGER NOT NULL REFERENCES reviews(id),
                    user_id INTEGER NOT NULL REFERENCES users(id),
                    created_at REAL NOT NULL,
                    PRIMARY KEY (review_id, user_id)
                );
                CREATE TABLE IF NOT EXISTS review_reports (
                    review_id INTEGER NOT NULL REFERENCES reviews(id),
                    reporter_id INTEGER NOT NULL REFERENCES users(id),
                    created_at REAL NOT NULL,
                    PRIMARY KEY (review_id, reporter_id)
                );
                CREATE TABLE IF NOT EXISTS review_submissions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES users(id),
                    created_at REAL NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_review_submissions_user
                    ON review_submissions(user_id, created_at);
                """
            )
            # Migrations for databases created before terms/exchange support.
            cols = {r[1] for r in conn.execute("PRAGMA table_info(users)")}
            if "terms_version" not in cols:
                conn.execute("ALTER TABLE users ADD COLUMN terms_version TEXT")
            if "terms_accepted_at" not in cols:
                conn.execute(
                    "ALTER TABLE users ADD COLUMN terms_accepted_at REAL")
            if "gender" not in cols:
                conn.execute("ALTER TABLE users ADD COLUMN gender TEXT")
            # Wersely Social profile fields (bio / open-to-friends / display
            # toggles). Existing users keep prior behaviour: searchable and
            # open to requests until they turn it off in their profile.
            for col, ddl in (
                ("bio", "ALTER TABLE users ADD COLUMN bio TEXT"),
                ("open_to_friends",
                 "ALTER TABLE users ADD COLUMN open_to_friends"
                 " INTEGER NOT NULL DEFAULT 1"),
                ("show_region",
                 "ALTER TABLE users ADD COLUMN show_region"
                 " INTEGER NOT NULL DEFAULT 1"),
                ("show_rank",
                 "ALTER TABLE users ADD COLUMN show_rank"
                 " INTEGER NOT NULL DEFAULT 1"),
                ("rank_label", "ALTER TABLE users ADD COLUMN rank_label TEXT"),
                ("anon_questions_open",
                 "ALTER TABLE users ADD COLUMN anon_questions_open"
                 " INTEGER NOT NULL DEFAULT 0"),
                ("premium_tier",
                 "ALTER TABLE users ADD COLUMN premium_tier TEXT"),
                ("premium_until",
                 "ALTER TABLE users ADD COLUMN premium_until REAL"),
            ):
                if col not in cols:
                    conn.execute(ddl)
            rcols = {r[1] for r in conn.execute("PRAGMA table_info(reports)")}
            if "group_message_id" not in rcols:
                conn.execute("ALTER TABLE reports ADD COLUMN"
                             " group_message_id INTEGER")
            if "review_id" not in rcols:
                conn.execute("ALTER TABLE reports ADD COLUMN"
                             " review_id INTEGER")
            mcols = {r[1] for r in conn.execute("PRAGMA table_info(messages)")}
            if "kind" not in mcols:
                conn.execute("ALTER TABLE messages ADD COLUMN kind"
                             " TEXT NOT NULL DEFAULT 'text'")
            if "gif_id" not in mcols:
                conn.execute("ALTER TABLE messages ADD COLUMN gif_id TEXT")
            conn.commit()
            _initialized = True
    # Lazy purge on every social DB open (startup + activity): expired
    # messages are removed even if the server was asleep at expiry time,
    # and list/preview queries also filter them out as a second guard.
    _purge_expired_messages(conn)
    _start_message_cleanup()
    return conn


# ------------------------------------------------------------------ auth
def _hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 200_000)
    return f"pbkdf2_sha256$200000${salt.hex()}${digest.hex()}"


def _check_password(password: str, stored: str) -> bool:
    try:
        _, iterations, salt_hex, digest_hex = stored.split("$")
        digest = hashlib.pbkdf2_hmac(
            "sha256", password.encode(), bytes.fromhex(salt_hex), int(iterations)
        )
        return hmac.compare_digest(digest.hex(), digest_hex)
    except (ValueError, TypeError):
        return False


def _new_session(conn: sqlite3.Connection, user_id: int) -> str:
    token = secrets.token_urlsafe(32)
    conn.execute(
        "INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?,?,?)",
        (hashlib.sha256(token.encode()).hexdigest(), user_id,
         time.time() + SESSION_DAYS * 86400),
    )
    conn.commit()
    return token


def _current_user(authorization: str | None) -> sqlite3.Row:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "Please sign in to use Friends & Chat.")
    token = authorization.split(" ", 1)[1].strip()
    conn = _db()
    try:
        row = conn.execute(
            """SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
               WHERE s.token_hash = ? AND s.expires_at > ?""",
            (hashlib.sha256(token.encode()).hexdigest(), time.time()),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        raise HTTPException(401, "Your session expired. Please sign in again.")
    return row


def _optional_user(authorization: str | None) -> sqlite3.Row | None:
    """Signed-in user if a valid token was sent, else None (public
    endpoints such as the reviews list never require an account)."""
    if not authorization:
        return None
    try:
        return _current_user(authorization)
    except HTTPException:
        return None


def _col(row: sqlite3.Row, name: str, default=None):
    return row[name] if name in row.keys() else default


def _public_user(row: sqlite3.Row, relationship: str | None = None) -> dict:
    # Bio + open status are public by the user's own choice; rank only
    # when its display toggle is on. Region is auto-detected and used
    # silently for festival greetings — it is NEVER shown publicly.
    # Gender is NEVER public.
    show_rank = bool(_col(row, "show_rank", 1))
    out = {
        "id": row["id"],
        "username": row["username"],
        "dp_sticker": row["dp_sticker"],
        "bio": _col(row, "bio"),
        "open_to_friends": bool(_col(row, "open_to_friends", 1)),
        "rank_label": _col(row, "rank_label") if show_rank else None,
        "anon_questions_open": bool(_col(row, "anon_questions_open", 0)),
        "premium_tier": _premium_tier_of(row),
        "verified": _premium_tier_of(row) is not None,
    }
    if relationship is not None:
        out["relationship"] = relationship
    return out


def _me(row: sqlite3.Row) -> dict:
    out = _public_user(row)
    out.update({
        # Owner sees own rank + display toggle. Region stays silent
        # (auto-detected; manual override lives in homepage settings).
        "rank_label": _col(row, "rank_label"),
        "show_rank": bool(_col(row, "show_rank", 1)),
        "strikes": row["strikes"],
        "muted_until": row["muted_until"] if row["muted_until"] > time.time() else None,
        "messages_per_day": "unlimited",
        # Chosen once at creation; can never be changed (see PATCH /me).
        "username_permanent": True,
        "terms_version": _col(row, "terms_version"),
        # Optional gender: returned only to the account owner, never public.
        "gender": _col(row, "gender"),
    })
    return out


_USERNAME_RE = re.compile(r"^[A-Za-z0-9_.\-]{3,24}$")

# Reserved names + impersonation guard: a username is permanent, so it
# must not pretend to be Wersely, its team, or a safety/admin role.
_RESERVED_CANONICAL = {
    "admin", "administrator", "wersely", "werselyofficial", "official",
    "support", "moderator", "mod", "system", "staff", "team", "help",
    "safety", "security", "owner", "founder",
}
_RESERVED_SUBSTRINGS = ("wersely", "admin", "moderator", "official",
                        "supportteam")


def _canonical_username(username: str) -> str:
    """Letters/digits only, lowercased — 'a.lice', 'a_lice' and 'alice'
    all canonicalise alike so look-alike names can be refused."""
    return re.sub(r"[^a-z0-9]", "", username.lower())


def _reserved_username(username: str) -> bool:
    canon = _canonical_username(username)
    return (canon in _RESERVED_CANONICAL
            or any(part in canon for part in _RESERVED_SUBSTRINGS))

_REGIONS = {"India", "United States", "United Kingdom", "UAE", "Canada",
            "Australia", "Europe", "Asia", "Africa", "Latin America", "Global"}
_GENDERS = {"female", "male", "nonbinary", "prefer-not"}


def _clean_gender(gender: str | None) -> str | None:
    if gender is None or gender == "":
        return None
    if gender not in _GENDERS:
        raise HTTPException(400, "Please choose a valid gender option, or leave it blank.")
    return gender


def _clean_region(region: str | None) -> str:
    return region if region in _REGIONS else "Global"


_RANK_LABELS = {"Page Rookie", "Paper Pal", "Merge Apprentice",
                "Document Ranger", "PDF Knight", "Archive Ace",
                "Grand Archivist", "Legend of Pages"}


def _clean_rank(rank_label: str | None) -> str | None:
    return rank_label if rank_label in _RANK_LABELS else None


_BIO_LINK_RE = re.compile(
    r"(https?://|www\.|\b[\w\-]+\.(?:com|net|org|io|in|co|me|gg|xyz|"
    r"site|link|app)\b|@[\w.]{2,})", re.I)


def _clean_bio(bio: str | None) -> str | None:
    """Optional short bio, public by choice. Same safety filter as chat,
    plus no links or social handles (those move only via Exchange socials)."""
    if bio is None:
        return None
    text = " ".join(bio.split()).strip()
    if not text:
        return None
    if len(text) > 160:
        raise HTTPException(400, "Bio must be 160 characters or less.")
    if _BIO_LINK_RE.search(text) or moderate(text) is not None:
        raise HTTPException(
            400,
            "That bio isn't allowed. Keep it kind, and please don't put phone "
            "numbers, emails, links, social handles or personal/financial/ID "
            "details in your bio — socials can be shared later through "
            "'Exchange socials' when both people agree.",
        )
    return text


class RegisterIn(BaseModel):
    username: str
    password: str
    region: str | None = None
    dp_sticker: str | None = Field(default=None, max_length=40)
    terms_accepted: bool = False
    gender: str | None = None  # optional, stored only if chosen
    bio: str | None = Field(default=None, max_length=200)
    open_to_friends: bool = True  # explicit choice at creation; default on
    show_region: bool = False  # legacy field, ignored: region never shown
    show_rank: bool = True
    rank_label: str | None = Field(default=None, max_length=40)


class LoginIn(BaseModel):
    username: str
    password: str


class ProfileIn(BaseModel):
    # Accepted only so a change attempt gets a clear refusal instead of
    # being silently ignored: the username is permanent (see update_me).
    username: str | None = None
    region: str | None = None
    dp_sticker: str | None = Field(default=None, max_length=40)
    gender: str | None = None  # optional; "" clears it
    bio: str | None = Field(default=None, max_length=200)  # "" clears it
    open_to_friends: bool | None = None
    show_region: bool | None = None
    show_rank: bool | None = None
    rank_label: str | None = Field(default=None, max_length=40)
    anon_questions_open: bool | None = None


class DeleteAccountIn(BaseModel):
    password: str
    # Explicit confirmation from the delete popup; anything but True is
    # refused so an accidental/partial request can never delete an account.
    confirm: bool = False


# Login brute-force guard: 10 failed attempts / 10 min per IP+username.
_login_fails: dict[str, deque] = defaultdict(deque)
_login_lock = threading.Lock()


def _login_guard(key: str) -> None:
    now = time.time()
    with _login_lock:
        q = _login_fails[key]
        while q and q[0] < now - 600:
            q.popleft()
        if len(q) >= 10:
            raise HTTPException(429, "Too many sign-in attempts. Please wait a few minutes.")


def _login_failed(key: str) -> None:
    with _login_lock:
        _login_fails[key].append(time.time())


@router.post("/register")
def register(body: RegisterIn):
    username = body.username.strip()
    if not _USERNAME_RE.match(username):
        raise HTTPException(400, "Username must be 3–24 characters: letters, numbers, _ . -")
    if username.isdigit() and len(username) >= 7:
        raise HTTPException(
            400, "Username cannot be a phone-like number. Please pick a name.")
    if moderate(username) is not None or _reserved_username(username):
        raise HTTPException(
            400, "That username is not allowed (reserved or impersonating "
                 "names are refused). Please pick another.")
    if len(body.password) < 8:
        raise HTTPException(400, "Password must be at least 8 characters.")
    if not body.terms_accepted:
        raise HTTPException(
            400, "Please accept the Community Rules and Terms & Conditions "
                 "to create your free Wersely Social profile.")
    bio = _clean_bio(body.bio)
    conn = _db()
    try:
        # Impersonation confusion: refuse names that differ from an
        # existing username only by punctuation/case (alice vs a.lice).
        canon = _canonical_username(username)
        for row in conn.execute("SELECT username FROM users"):
            if _canonical_username(row["username"]) == canon:
                raise HTTPException(
                    409, "That username is taken or too similar to an "
                         "existing one. Usernames are permanent, so please "
                         "pick a clearly different name.")
        now = time.time()
        cur = conn.execute(
            "INSERT INTO users(username, password_hash, region, dp_sticker,"
            " created_at, terms_version, terms_accepted_at, gender, bio,"
            " open_to_friends, show_region, show_rank, rank_label)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (username, _hash_password(body.password), _clean_region(body.region),
             body.dp_sticker, now, TERMS_VERSION, now, _clean_gender(body.gender),
             bio, int(body.open_to_friends), 0,  # region never shown
             int(body.show_rank), _clean_rank(body.rank_label)),
        )
        conn.commit()
        user = conn.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
        token = _new_session(conn, user["id"])
        return {"ok": True, "token": token, "user": _me(user)}
    except sqlite3.IntegrityError:
        raise HTTPException(409, "That username is taken. Try another one.")
    finally:
        conn.close()


@router.post("/login")
def login(body: LoginIn, request: Request):
    ip = request.client.host if request.client else "unknown"
    key = f"{ip}:{body.username.strip().lower()}"
    _login_guard(key)
    conn = _db()
    try:
        user = conn.execute(
            "SELECT * FROM users WHERE username = ? COLLATE NOCASE",
            (body.username.strip(),),
        ).fetchone()
        if user is None or not _check_password(body.password, user["password_hash"]):
            _login_failed(key)
            raise HTTPException(401, "Incorrect username or password.")
        token = _new_session(conn, user["id"])
        return {"ok": True, "token": token, "user": _me(user)}
    finally:
        conn.close()


@router.post("/logout")
def logout(authorization: str | None = Header(default=None)):
    if authorization and authorization.lower().startswith("bearer "):
        token = authorization.split(" ", 1)[1].strip()
        conn = _db()
        try:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?",
                         (hashlib.sha256(token.encode()).hexdigest(),))
            conn.commit()
        finally:
            conn.close()
    return {"ok": True}


@router.get("/me")
def me(authorization: str | None = Header(default=None)):
    return {"ok": True, "user": _me(_current_user(authorization))}


@router.patch("/me")
def update_me(body: ProfileIn, authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    if (body.username is not None
            and body.username.strip().lower() != user["username"].lower()):
        # There is deliberately no username-change endpoint: the name is
        # chosen once and permanent, so friends always know who is who.
        raise HTTPException(
            400, "Your username is permanent and can't be changed. "
                 "Everything else on your profile can be edited here.")
    conn = _db()
    try:
        if body.region is not None:
            conn.execute("UPDATE users SET region = ? WHERE id = ?",
                         (_clean_region(body.region), user["id"]))
        if body.dp_sticker is not None:
            conn.execute("UPDATE users SET dp_sticker = ? WHERE id = ?",
                         (body.dp_sticker or None, user["id"]))
        if body.gender is not None:
            conn.execute("UPDATE users SET gender = ? WHERE id = ?",
                         (_clean_gender(body.gender), user["id"]))
        if body.bio is not None:
            conn.execute("UPDATE users SET bio = ? WHERE id = ?",
                         (_clean_bio(body.bio), user["id"]))
        if body.open_to_friends is not None:
            conn.execute("UPDATE users SET open_to_friends = ? WHERE id = ?",
                         (int(body.open_to_friends), user["id"]))
        # show_region is legacy/ignored: region is auto-detected, used
        # silently for festivals, and never displayed. Force it off.
        conn.execute("UPDATE users SET show_region = 0 WHERE id = ?",
                     (user["id"],))
        if body.show_rank is not None:
            conn.execute("UPDATE users SET show_rank = ? WHERE id = ?",
                         (int(body.show_rank), user["id"]))
        if body.anon_questions_open is not None:
            conn.execute(
                "UPDATE users SET anon_questions_open = ? WHERE id = ?",
                (int(body.anon_questions_open), user["id"]))
        if body.rank_label is not None:
            conn.execute("UPDATE users SET rank_label = ? WHERE id = ?",
                         (_clean_rank(body.rank_label), user["id"]))
        conn.commit()
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
        return {"ok": True, "user": _me(row)}
    finally:
        conn.close()


# ---------------------------------------------------------- account deletion
# Permanent, self-service, password-confirmed. A stolen session token alone
# is not enough: the password must be re-entered, explicit confirmation is
# required, and wrong-password attempts are throttled per account.
_delete_fails: dict[int, deque] = defaultdict(deque)
_delete_lock = threading.Lock()


def _delete_guard(user_id: int) -> None:
    now = time.time()
    with _delete_lock:
        q = _delete_fails[user_id]
        while q and q[0] < now - 600:
            q.popleft()
        if len(q) >= 10:
            raise HTTPException(
                429, "Too many incorrect deletion attempts. "
                     "Please wait a few minutes.")


def _delete_failed(user_id: int) -> None:
    with _delete_lock:
        _delete_fails[user_id].append(time.time())


def _delete_account(body: DeleteAccountIn,
                    authorization: str | None) -> dict:
    user = _current_user(authorization)
    if body.confirm is not True:
        raise HTTPException(
            400, "Please explicitly confirm that you understand deletion "
                 "is permanent.")
    _delete_guard(user["id"])
    if not _check_password(body.password, user["password_hash"]):
        _delete_failed(user["id"])
        raise HTTPException(
            401, "Incorrect password — your account was not deleted.")
    uid = user["id"]
    username = user["username"]
    conn = _db()
    try:
        # One transaction: either everything goes or nothing does. Order
        # respects foreign keys (children before the users row). Reports
        # involving the account are removed with it — both reports they
        # filed and reports about them — along with their moderation
        # log/strikes, so no orphaned personal data remains.
        with conn:
            conn.execute(
                "DELETE FROM reports WHERE reporter_id = ? OR reported_id = ?",
                (uid, uid))
            conn.execute(
                "DELETE FROM moderation_log WHERE user_id = ?", (uid,))
            conn.execute(
                "DELETE FROM message_reactions WHERE user_id = ?"
                " OR message_id IN (SELECT id FROM messages"
                " WHERE sender_id = ? OR recipient_id = ?)",
                (uid, uid, uid))
            conn.execute(
                "DELETE FROM anon_questions"
                " WHERE owner_id = ? OR asker_id = ?", (uid, uid))
            conn.execute(
                "DELETE FROM confession_reactions WHERE user_id = ?"
                " OR confession_id IN (SELECT id FROM confessions"
                " WHERE author_id = ?)", (uid, uid))
            conn.execute(
                "DELETE FROM confession_reports WHERE reporter_id = ?"
                " OR confession_id IN (SELECT id FROM confessions"
                " WHERE author_id = ?)", (uid, uid))
            conn.execute(
                "DELETE FROM confessions WHERE author_id = ?", (uid,))
            conn.execute(
                "DELETE FROM review_helpful WHERE user_id = ?"
                " OR review_id IN (SELECT id FROM reviews"
                " WHERE user_id = ?)", (uid, uid))
            conn.execute(
                "DELETE FROM review_reports WHERE reporter_id = ?"
                " OR review_id IN (SELECT id FROM reviews"
                " WHERE user_id = ?)", (uid, uid))
            conn.execute(
                "DELETE FROM review_submissions WHERE user_id = ?",
                (uid,))
            conn.execute(
                "DELETE FROM reviews WHERE user_id = ?", (uid,))
            conn.execute(
                "DELETE FROM feature_interest WHERE identity = ?",
                (f"user:{uid}",))
            conn.execute(
                "DELETE FROM puzzle_attempts WHERE user_id = ?", (uid,))
            conn.execute(
                "DELETE FROM compliments WHERE sender_id = ?"
                " OR receiver_id = ?", (uid, uid))
            for _tid in [r[0] for r in conn.execute(
                    "SELECT id FROM teams WHERE owner_id = ?", (uid,))]:
                conn.execute("DELETE FROM team_events WHERE team_id = ?",
                             (_tid,))
                conn.execute(
                    "DELETE FROM team_announcements WHERE team_id = ?",
                    (_tid,))
                conn.execute(
                    "DELETE FROM team_members WHERE team_id = ?", (_tid,))
                conn.execute("DELETE FROM teams WHERE id = ?", (_tid,))
            conn.execute(
                "DELETE FROM team_events WHERE actor_id = ?", (uid,))
            conn.execute(
                "DELETE FROM team_announcements WHERE author_id = ?",
                (uid,))
            conn.execute(
                "DELETE FROM team_members WHERE user_id = ?", (uid,))
            conn.execute("DELETE FROM user_badges WHERE user_id = ?",
                         (uid,))
            conn.execute("DELETE FROM game_events WHERE user_id = ?",
                         (uid,))
            conn.execute("DELETE FROM gamification WHERE user_id = ?",
                         (uid,))
            conn.execute("DELETE FROM payments WHERE user_id = ?",
                         (uid,))
            conn.execute("DELETE FROM subscriptions WHERE user_id = ?",
                         (uid,))
            conn.execute(
                "DELETE FROM group_reactions WHERE user_id = ?"
                " OR group_message_id IN (SELECT id FROM group_messages"
                " WHERE sender_id = ?)", (uid, uid))
            conn.execute(
                "DELETE FROM group_messages WHERE sender_id = ?", (uid,))
            for _gid in [r[0] for r in conn.execute(
                    "SELECT id FROM group_chats WHERE owner_id = ?",
                    (uid,))]:
                _next = conn.execute(
                    "SELECT user_id FROM group_members WHERE group_id = ?"
                    " AND user_id != ? ORDER BY"
                    " CASE role WHEN 'admin' THEN 0 ELSE 1 END, joined_at"
                    " LIMIT 1", (_gid, uid)).fetchone()
                if _next is None:
                    conn.execute(
                        "DELETE FROM group_reactions WHERE"
                        " group_message_id IN (SELECT id FROM"
                        " group_messages WHERE group_id = ?)", (_gid,))
                    conn.execute(
                        "DELETE FROM group_messages WHERE group_id = ?",
                        (_gid,))
                    conn.execute(
                        "DELETE FROM group_reads WHERE group_id = ?",
                        (_gid,))
                    conn.execute(
                        "DELETE FROM group_members WHERE group_id = ?",
                        (_gid,))
                    conn.execute("DELETE FROM group_chats WHERE id = ?",
                                 (_gid,))
                else:
                    conn.execute(
                        "UPDATE group_chats SET owner_id = ? WHERE id = ?",
                        (_next[0], _gid))
                    conn.execute(
                        "UPDATE group_members SET role = 'owner'"
                        " WHERE group_id = ? AND user_id = ?",
                        (_gid, _next[0]))
            conn.execute("DELETE FROM group_reads WHERE user_id = ?",
                         (uid,))
            conn.execute("DELETE FROM group_members WHERE user_id = ?",
                         (uid,))
            conn.execute(
                "DELETE FROM social_exchanges"
                " WHERE requester_id = ? OR recipient_id = ?", (uid, uid))
            conn.execute(
                "DELETE FROM messages"
                " WHERE sender_id = ? OR recipient_id = ?", (uid, uid))
            conn.execute(
                "DELETE FROM blocks WHERE blocker_id = ? OR blocked_id = ?",
                (uid, uid))
            conn.execute(
                "DELETE FROM friendships"
                " WHERE user_low = ? OR user_high = ? OR requester_id = ?",
                (uid, uid, uid))
            conn.execute("DELETE FROM sessions WHERE user_id = ?", (uid,))
            conn.execute("DELETE FROM users WHERE id = ?", (uid,))
    finally:
        conn.close()
    _purge_user_calls(uid)
    _purge_user_listen(uid)
    # Drop in-memory traces too (anti-spam burst + login/delete throttles).
    with _burst_lock:
        _burst.pop(uid, None)
    with _delete_lock:
        _delete_fails.pop(uid, None)
    with _login_lock:
        suffix = f":{username.lower()}"
        for key in [k for k in _login_fails if k.endswith(suffix)]:
            del _login_fails[key]
    return {
        "ok": True,
        "deleted": True,
        "username": username,
        "username_available": True,
        "message": (
            "Your Wersely Social account and all its data were permanently "
            "deleted. If you return, you can create a brand-new profile — "
            "even with the same username, if it is still free."),
    }


@router.post("/me/delete-account")
def delete_account(body: DeleteAccountIn,
                   authorization: str | None = Header(default=None)):
    return _delete_account(body, authorization)


@router.delete("/me")
def delete_me(body: DeleteAccountIn,
              authorization: str | None = Header(default=None)):
    return _delete_account(body, authorization)


# ------------------------------------------------------------- moderation
# Server-side filter, checked BEFORE a message is stored or delivered.
# Normalization defeats common evasions: leetspeak (f*ck, sh1t), spaced
# letters (f u c k), repeated letters (fuuuck), accents and punctuation.
# Short/ambiguous words match on token boundaries only, so innocent words
# like "class", "hello" or "assassin" are not blocked.

_LEET = str.maketrans({"0": "o", "1": "i", "3": "e", "4": "a", "5": "s",
                       "7": "t", "@": "a", "$": "s", "!": "i", "+": "t"})

_WORDS: dict[str, set[str]] = {
    "profanity": {
        "fuck", "fucking", "fucker", "motherfucker", "shit", "shitty",
        "bullshit", "bitch", "bastard", "asshole", "dickhead", "prick",
        "wanker", "bollocks", "cunt", "piss", "damn", "crap",
        "madarchod", "bhenchod", "behenchod", "chutiya", "gandu",
        "harami", "kamina", "randi", "bhosdike", "lavde", "lund",
    },
    "hate": {
        "nigger", "nigga", "faggot", "retard", "retarded", "tranny",
        "chink", "spic", "kike", "wetback", "raghead", "paki",
    },
    "sexual": {
        "porn", "pornhub", "xxx", "blowjob", "handjob", "dildo",
        "pussy", "cock", "boobs", "nudes", "sexting", "horny",
    },
    "harassment": {
        "kys", "loser", "idiot", "stupid", "moron", "dumbass", "ugly",
        "worthless", "pathetic", "freak", "weirdo", "creep",
    },
}

_PHRASES: dict[str, list[str]] = {
    "threats": [
        "kill you", "kill yourself", "i will kill", "murder you",
        "beat you up", "bomb threat", "shoot you", "stab you",
        "rape you", "find your address", "dox you",
    ],
    "harassment": [
        "nobody likes you", "you are worthless", "go die", "hang yourself",
        "shut up idiot", "you are stupid", "you are ugly",
    ],
    "sexual": [
        "send nudes", "send pics", "show your body",
    ],
}


def _normalize(text: str) -> tuple[str, str]:
    """Return (token text, collapsed letters-only text), evasion-resistant."""
    t = unicodedata.normalize("NFKD", text.lower())
    t = "".join(c for c in t if not unicodedata.combining(c))
    t = t.translate(_LEET)
    t = re.sub(r"[*#_.\-~]", "", t)              # f*ck -> fck handled below
    tokens = re.sub(r"[^a-z0-9 ]+", " ", t)
    tokens = re.sub(r"\s+", " ", tokens).strip()
    # squeeze repeated letters: fuuuck -> fuck, shiiit -> shit
    squeezed = re.sub(r"(.)\1{2,}", r"\1", tokens)
    collapsed = re.sub(r"[^a-z]", "", squeezed)
    collapsed = re.sub(r"(.)\1{2,}", r"\1", collapsed)
    return squeezed, collapsed


_CENSORED = [
    (r"f[*#@]ck", "profanity"), (r"sh[*#@]t", "profanity"),
    (r"b[*#@]tch", "profanity"), (r"a[*#@]shole", "profanity"),
    (r"c[*#@]nt", "profanity"), (r"n[*#@]gg", "hate"),
    (r"p[*#@]ssy", "sexual"), (r"d[*#@]ck", "sexual"),
]

# Innocent words that contain a blocked substring — stripped before the
# collapsed check so "class" is fine but "class, fuck you" is still caught.
_INNOCENT = ("class", "assassin", "shiitake", "scunthorpe", "cocktail",
             "peacock", "hancock", "dickens", "classic", "passage",
             "embarrass", "grass", "brass", "hello", "shell")


# ------------------------------------------------- personal-data safety
# Phone numbers (any region), emails, off-platform handles, bank/card/OTP
# details, government IDs and precise addresses are blocked BEFORE storage
# or delivery. Social handles may only be exchanged through the structured
# consent flow below (both people accept, terms recorded) — never as free
# text, and phone numbers are never allowed anywhere in chat.
# Innocent guards: dates, prices, page counts, years, times and ordinary
# numbers pass (see tests). No filter is perfect.

_CONTACT_CONTEXT = re.compile(
    r"\b(call|phone|mobile|cell|whatsapp|telegram|signal|viber|contact|"
    r"text me|reach me|ring me|my number|number is|dial)\b")
_GUARD_CONTEXT = re.compile(
    r"\b(isbn|order|invoice|tracking|ticket|booking|reference|ref|"
    r"page|pages|file|files|price|total|amount|year|version)\b")
_CANDIDATE_RE = re.compile(r"\+?\(?\d[\d\s.\-()]{4,}\d")
_EMAIL_RE = re.compile(r"\b[\w.+\-]+@[\w\-]+(?:\.[\w\-]+)+\b")
_UPI_RE = re.compile(
    r"\b[\w.\-]{2,}@(?:ok[a-z]+|paytm|ybl|upi|apl|ibl|axl|fbl|"
    r"sbi|hdfcbank|icicibank|axisbank|kotak)\b", re.I)
_PAN_RE = re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b")
_SSN_RE = re.compile(r"\b\d{3}-\d{2}-\d{4}\b")
_IBAN_RE = re.compile(
    r"\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,3})?\b")
_SOCIAL_URL_RE = re.compile(
    r"(wa\.me|t\.me|telegram\.me|instagram\.com|snapchat\.com|"
    r"facebook\.com|fb\.com|twitter\.com|discord\.gg|discord\.com|"
    r"linktr\.ee|bit\.ly|tinyurl\.com)", re.I)
_OFFPLATFORM_RE = [
    re.compile(r"\b(whatsapp|telegram|signal|viber|imo)\s+(me|number|no\.?|par|pe|karo)\b", re.I),
    re.compile(r"\bmy\s+(whatsapp|telegram|signal|insta|instagram|snap|snapchat|discord)\b", re.I),
    re.compile(r"\b(add|dm|message|text|contact|find|follow)\s+me\s+on\s+"
               r"(whatsapp|telegram|signal|instagram|insta|snapchat|snap|facebook|discord|twitter|x)\b", re.I),
    re.compile(r"\b(insta|instagram|snap|snapchat|telegram|discord|twitter)\s*"
               r"(id|handle|username)?\s*[:@]\s*@?[\w.]{3,}", re.I),
    re.compile(r"\b(whatsapp|telegram|signal)\s*(id|handle|username)\s*[:@]?\s*@?[\w.+]{3,}", re.I),
]
_SECRET_PATTERNS = [
    # OTP / PIN / CVV with a value, either order
    re.compile(r"\b(otp|one[- ]time\s+(?:password|code)|verification code|"
               r"security code|cvv|pin|passcode)\b\s*(?:is|:|=|-)?\s*\d{3,8}\b", re.I),
    re.compile(r"\b\d{3,8}\b\s*(?:is\s+)?(?:my\s+)?\b(otp|verification code|security code)\b", re.I),
    re.compile(r"\b(?:my\s+)?(?:password|passwd|pwd)\s*(?:is|:|=)\s*"
               r"(?!required\b|wrong\b|incorrect\b|expired\b|reset\b|"
               r"protected\b|locked\b|missing\b|changed\b|the\b|a\b)\S+", re.I),
]
_ID_CONTEXT_RE = re.compile(
    r"\b(aadhaar|aadhar|uidai|pan card|passport|driving licen[cs]e|"
    r"voter id|national id|social security|ssn)\b", re.I)
_BANK_CONTEXT_RE = re.compile(
    r"\b(bank account|account number|account no|a/c|acct|iban|swift|"
    r"ifsc|routing number|sort code)\b", re.I)
_ADDRESS_PATTERNS = [
    re.compile(r"\bmy\s+(?:home\s+)?address\s+is\b", re.I),
    re.compile(r"\b(?:flat|house|door|plot)\s*(?:no\.?|number|#)?\s*\d+", re.I),
    re.compile(r"\b\d{1,5}[a-z]?\s+(?:[a-z]+\s+){0,3}"
               r"(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|nagar|colony)\b", re.I),
    re.compile(r"\b(?:pin\s?code|pincode|postal code|zip code)\b[^a-z0-9]{0,10}\d{4,6}\b", re.I),
]

_NUMBER_WORDS = {
    "zero": "0", "oh": "0", "one": "1", "two": "2", "three": "3",
    "four": "4", "five": "5", "six": "6", "seven": "7", "eight": "8",
    "nine": "9", "shunya": "0", "ek": "1", "do": "2", "teen": "3",
    "char": "4", "paanch": "5", "panch": "5", "chhe": "6", "cheh": "6",
    "saat": "7", "aath": "8", "nau": "9",
}


def _spelled_digit_run(text: str) -> int:
    """Longest run of spelled-out digits ('nine eight seven …')."""
    best = run = 0
    tokens = re.findall(r"[a-z]+", text.lower())
    i = 0
    while i < len(tokens):
        tok = tokens[i]
        if tok in ("double", "triple") and i + 1 < len(tokens) \
                and tokens[i + 1] in _NUMBER_WORDS:
            run += 2 if tok == "double" else 3
            i += 2
        elif tok in _NUMBER_WORDS and tok not in ("do", "char", "teen", "ek"):
            run += 1
            i += 1
        elif tok in ("do", "char", "teen", "ek") and run >= 2:
            run += 1  # Hindi digit words only inside an existing run
            i += 1
        else:
            run = 0
            i += 1
        best = max(best, run)
    return best


def _luhn_ok(digits: str) -> bool:
    total, alt = 0, False
    for ch in reversed(digits):
        d = int(ch)
        if alt:
            d = d * 2 - 9 if d * 2 > 9 else d * 2
        total += d
        alt = not alt
    return total % 10 == 0


def _iban_ok(candidate: str) -> bool:
    compact = re.sub(r"\s+", "", candidate).upper()
    if not (15 <= len(compact) <= 34):
        return False
    rearranged = compact[4:] + compact[:4]
    numeric = "".join(str(int(c, 36)) for c in rearranged)
    return int(numeric) % 97 == 1


def _personal_data_category(text: str) -> str | None:
    lowered = text.lower()
    if _UPI_RE.search(text):
        return "personal_financial"
    if _EMAIL_RE.search(text):
        return "personal_contact"
    if _SOCIAL_URL_RE.search(text):
        return "personal_contact"
    if any(p.search(text) for p in _OFFPLATFORM_RE):
        return "personal_contact"
    if re.search(r"(https?://|www\.)", lowered) and _CONTACT_CONTEXT.search(lowered):
        return "personal_contact"
    for pattern in _SECRET_PATTERNS:
        if pattern.search(text):
            return "personal_financial"
    if _PAN_RE.search(text) or _SSN_RE.search(text):
        return "personal_id"
    for m in _IBAN_RE.finditer(text.upper()):
        if _iban_ok(m.group(0)):
            return "personal_financial"
    if any(p.search(text) for p in _ADDRESS_PATTERNS):
        return "personal_id"
    if _spelled_digit_run(text) >= 7:
        return "personal_contact"

    contact = bool(_CONTACT_CONTEXT.search(lowered))
    guard = bool(_GUARD_CONTEXT.search(lowered)) and not contact
    id_context = bool(_ID_CONTEXT_RE.search(lowered))
    bank_context = bool(_BANK_CONTEXT_RE.search(lowered))
    for m in _CANDIDATE_RE.finditer(text):
        raw = m.group(0)
        digits = re.sub(r"\D", "", raw)
        groups = [len(g) for g in re.findall(r"\d+", raw)]
        n = len(digits)
        if n < 7:
            continue
        # Innocent formats: dates (17-12-2026 / 2026-12-17), year ranges.
        if groups in ([2, 2, 4], [4, 2, 2], [1, 2, 4], [2, 1, 4], [4, 4]):
            continue
        if 13 <= n <= 19 and _luhn_ok(digits):
            return "personal_financial"  # payment card
        if n == 12 and groups == [4, 4, 4]:
            return "personal_id"  # Aadhaar-like
        if id_context and n >= 8:
            return "personal_id"
        if bank_context and n >= 6:
            return "personal_financial"
        if guard:
            continue  # order/invoice/page/price numbers, no contact intent
        if raw.lstrip().startswith("+") and 8 <= n <= 15:
            return "personal_contact"  # international format, any region
        if n == 10:
            return "personal_contact"  # IN / US / UAE national format
        if n == 11 and digits[0] in "01":
            return "personal_contact"  # 0-prefixed IN/UK, 1-prefixed US
        if 11 <= n <= 15:
            return "personal_contact"  # country code + number, grouped or bare
        if 7 <= n <= 9 and contact:
            return "personal_contact"  # short local number + contact intent
    return None


# ------------------------------------------------- illegal / harmful
# Solicitation-focused: discussing that drugs/fraud are harmful passes;
# buying, selling, recruiting or instructing is blocked.

_MINOR = r"(?:child|kid|minor|underage|under age|preteen|schoolgirl|schoolboy|young girl|young boy|teen(?:ager)?)"
_SEXUAL_TERM = r"(?:sex|sexual|nude|nudes|naked|porn|erotic|sext|sexting)"
_ILLEGAL_PATTERNS: list[tuple[str, list[re.Pattern]]] = [
    ("child_safety", [
        re.compile(rf"\b{_MINOR}\b.{{0,30}}\b{_SEXUAL_TERM}\b", re.I),
        re.compile(rf"\b{_SEXUAL_TERM}\b.{{0,30}}\b{_MINOR}\b", re.I),
        re.compile(rf"\b(?:send|share|trade|sell|buy)\b.{{0,25}}\b{_MINOR}\b"
                   rf".{{0,25}}\b(?:pics|photos|videos|nudes)\b", re.I),
        re.compile(rf"\b(?:looking for|want|date|dating|meet)\b.{{0,20}}\b"
                   rf"(?:minor|underage|young girl|young boy|schoolgirl|schoolboy)\b", re.I),
        re.compile(r"\b(?:child porn|child sexual|csam|kid porn|minor nudes|"
                   r"underage (?:sex|porn|nudes|dating))\b", re.I),
    ]),
    ("self_harm_support", [
        re.compile(r"\b(?:i want to (?:die|kill myself|end my life)|kill myself|"
                   r"end my life|i am suicidal|i'm suicidal|feeling suicidal|"
                   r"self[- ]harm|cut myself|hurt myself|no reason to live|"
                   r"better off dead|want to die)\b", re.I),
    ]),
    ("self_harm_encouragement", [
        re.compile(r"\b(?:you should (?:die|kill yourself)|go (?:die|kill yourself|"
                   r"hang yourself)|kill yourself|hang yourself)\b", re.I),
    ]),
    ("illegal_drugs", [
        re.compile(r"\b(?:buy|sell|selling|dealer|supply|order|score|get)\b.{0,25}"
                   r"\b(?:cocaine|heroin|meth|mdma|ecstasy|weed|marijuana|ganja|"
                   r"charas|hashish|opium|lsd|ketamine|smack|drugs?)\b", re.I),
        re.compile(r"\b(?:cocaine|heroin|meth|mdma|weed|marijuana|ganja|charas|"
                   r"hashish|opium|lsd|ketamine)\b.{0,25}"
                   r"\b(?:for sale|available|dealer|price|dm me|milega|chahiye)\b", re.I),
    ]),
    ("illegal_weapons", [
        re.compile(r"\b(?:buy|sell|selling|get|order)\b.{0,25}"
                   r"\b(?:gun|guns|firearm|pistol|rifle|ak-?47|grenade|explosives?)\b", re.I),
        re.compile(r"\b(?:make|build|making)\b.{0,20}\b(?:bomb|explosive|grenade)\b", re.I),
        re.compile(r"\b(?:illegal|unlicensed|smuggled)\s+(?:gun|firearm|weapon)s?\b", re.I),
    ]),
    ("illegal_fraud", [
        re.compile(r"\b(?:phishing|carding|money laundering|bank fraud|"
                   r"credit card fraud|otp scam|stolen credit cards?|"
                   r"mule account|sell bank accounts?|scam people|"
                   r"fake bank (?:app|website|call))\b", re.I),
    ]),
    ("illegal_hacking", [
        re.compile(r"\b(?:hack into|hacking service|crack (?:the )?password|"
                   r"ddos (?:for hire|service|attack)|ransomware|malware for sale|"
                   r"spyware|hack (?:her|his|their|someone'?s) (?:instagram|account|phone|whatsapp))\b", re.I),
    ]),
    ("illegal_fake_docs", [
        re.compile(r"\b(?:fake|forged|duplicate)\s+(?:id|passport|certificate|degree|"
                   r"aadhaar|aadhar|pan card|driving licen[cs]e|license|document|"
                   r"marksheet|visa)s?\b", re.I),
    ]),
    ("illegal_gambling", [
        re.compile(r"\b(?:betting tips|fixed match|satta|matka|casino bonus|"
                   r"online betting|betting id|gambling (?:site|app|bonus)|"
                   r"sure ?shot prediction|match fixing)\b", re.I),
    ]),
    ("illegal_extremist", [
        re.compile(r"\b(?:support|hail|join|praise|love|long live)\b.{0,20}"
                   r"\b(?:isis|islamic state|al[- ]qaeda|nazi|hitler)\b", re.I),
        re.compile(r"\b(?:heil hitler|white power|death to (?:all )?"
                   r"(?:muslims|hindus|christians|jews))\b", re.I),
    ]),
    ("illegal_other", [
        re.compile(r"\b(?:human trafficking|sell (?:my )?(?:kidney|organs?)|"
                   r"organ trafficking|child labou?r for hire)\b", re.I),
    ]),
]


def _illegal_category(text: str) -> str | None:
    for category, patterns in _ILLEGAL_PATTERNS:
        if any(p.search(text) for p in patterns):
            return category
    return None


def moderate(text: str) -> str | None:
    """Return the violation category, or None if the message is clean.

    Order matters: child safety and self-harm first, then personal data
    and illegal solicitation, then offensive language.
    """
    category = _illegal_category(text)
    if category is not None:
        return category
    category = _personal_data_category(text)
    if category is not None:
        return category
    lowered = text.lower()
    for pattern, category in _CENSORED:
        if re.search(pattern, lowered):
            return category
    tokens_text, collapsed = _normalize(text)
    for innocent in _INNOCENT:
        collapsed = collapsed.replace(innocent, "")
    token_set = set(tokens_text.split())
    for category, phrases in _PHRASES.items():
        for phrase in phrases:
            if phrase in tokens_text or phrase.replace(" ", "") in collapsed:
                return category
    for category, words in _WORDS.items():
        for word in words:
            if word in token_set:
                return category
            # spaced/punctuated evasion: "f u c k", "f.u.c.k" -> collapsed hit.
            # Only for longer, unambiguous terms to avoid false positives.
            if len(word) >= 4 and word in collapsed:
                return category
    return None


# ---------------------------------------------------------------- friends
def _pair(a: int, b: int) -> tuple[int, int]:
    return (a, b) if a < b else (b, a)


def _relationship(conn: sqlite3.Connection, me_id: int, other_id: int) -> str:
    if conn.execute(
        "SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?",
        (me_id, other_id),
    ).fetchone():
        return "blocked"
    low, high = _pair(me_id, other_id)
    row = conn.execute(
        "SELECT * FROM friendships WHERE user_low = ? AND user_high = ?", (low, high)
    ).fetchone()
    if row is None:
        return "none"
    if row["status"] == "accepted":
        return "friends"
    if row["status"] == "pending":
        return "request_sent" if row["requester_id"] == me_id else "request_received"
    return "none"


def _is_blocked_either(conn: sqlite3.Connection, a: int, b: int) -> bool:
    return conn.execute(
        """SELECT 1 FROM blocks WHERE (blocker_id = ? AND blocked_id = ?)
           OR (blocker_id = ? AND blocked_id = ?)""",
        (a, b, b, a),
    ).fetchone() is not None


@router.get("/users/search")
def search_users(q: str = "", authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    q = q.strip()[:24]
    if len(q) < 2:
        return {"ok": True, "users": []}
    conn = _db()
    try:
        rows = conn.execute(
            """SELECT * FROM users WHERE id != ? AND username LIKE ? ESCAPE '\\'
               ORDER BY username LIMIT 100""",
            (user["id"], "%" + q.replace("%", "\\%").replace("_", "\\_") + "%"),
        ).fetchall()
        out = []
        for r in rows:
            rel = _relationship(conn, user["id"], r["id"])
            # Closed profiles are hidden from search — except people you
            # already have a friendship/pending request with, so existing
            # friends and requests are unaffected by the toggle.
            if not _col(r, "open_to_friends", 1) and rel not in (
                    "friends", "request_sent", "request_received"):
                continue
            out.append(_public_user(r, rel))
            if len(out) >= 20:
                break
        return {"ok": True, "users": out}
    finally:
        conn.close()


@router.get("/people")
def people_directory(q: str = "", limit: int = 20, offset: int = 0,
                     authorization: str | None = Header(default=None)):
    """People who chose to be open to add friends (public by choice).

    Excludes yourself, blocked users (either way), existing friends and
    pending requests — everyone listed can be sent a request right away.
    """
    user = _current_user(authorization)
    limit = max(1, min(limit, 50))
    offset = max(0, offset)
    q = q.strip()[:60]
    conn = _db()
    try:
        like = "%" + q.replace("%", "\\%").replace("_", "\\_") + "%"
        rows = conn.execute(
            """SELECT * FROM users
               WHERE id != ? AND open_to_friends = 1
                 AND (username LIKE ? ESCAPE '\\'
                      OR COALESCE(bio, '') LIKE ? ESCAPE '\\')
               ORDER BY created_at DESC, username""",
            (user["id"], like, like),
        ).fetchall()
        people = []
        for r in rows:
            if _is_blocked_either(conn, user["id"], r["id"]):
                continue
            if _relationship(conn, user["id"], r["id"]) != "none":
                continue
            low, high = _pair(user["id"], r["id"])
            declined = conn.execute(
                "SELECT 1 FROM friendships WHERE user_low = ? AND user_high = ?"
                " AND status = 'declined'", (low, high)).fetchone()
            if declined:  # respect a decline; don't resurface them here
                continue
            people.append(_public_user(r, "none"))
        return {"ok": True, "people": people[offset:offset + limit],
                "total": len(people), "limit": limit, "offset": offset}
    finally:
        conn.close()


class FriendRequestIn(BaseModel):
    username: str | None = None
    user_id: int | None = None


@router.post("/friends/request")
def send_request(body: FriendRequestIn, authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        if body.user_id:
            other = conn.execute("SELECT * FROM users WHERE id = ?", (body.user_id,)).fetchone()
        elif body.username:
            other = conn.execute(
                "SELECT * FROM users WHERE username = ? COLLATE NOCASE",
                (body.username.strip(),),
            ).fetchone()
        else:
            raise HTTPException(400, "Tell us who to send the request to.")
        if other is None:
            raise HTTPException(404, "No Wersely user with that username.")
        if other["id"] == user["id"]:
            raise HTTPException(400, "You cannot send a friend request to yourself.")
        if _is_blocked_either(conn, user["id"], other["id"]):
            raise HTTPException(403, "You cannot send a request to this user.")
        rel = _relationship(conn, user["id"], other["id"])
        if rel == "friends":
            raise HTTPException(409, "You are already friends.")
        if rel == "request_sent":
            raise HTTPException(409, "Request already sent — waiting for them to accept.")
        if rel == "none" and not _col(other, "open_to_friends", 1):
            # Closed profile: no new requests. (If they requested you first,
            # rel is request_received and accepting back still works.)
            raise HTTPException(
                403, f"{other['username']} isn't open to new friend requests "
                     "right now. Please respect their choice.")
        low, high = _pair(user["id"], other["id"])
        now = time.time()
        if rel == "request_received":
            # They asked first; sending back = accepting.
            conn.execute(
                "UPDATE friendships SET status = 'accepted', updated_at = ?"
                " WHERE user_low = ? AND user_high = ?",
                (now, low, high),
            )
            conn.commit()
            return {"ok": True, "relationship": "friends",
                    "message": f"You and {other['username']} are now friends!"}
        conn.execute(
            """INSERT INTO friendships(user_low, user_high, requester_id, status,
               created_at, updated_at) VALUES (?,?,?,'pending',?,?)
               ON CONFLICT(user_low, user_high) DO UPDATE SET
                 requester_id = excluded.requester_id, status = 'pending',
                 updated_at = excluded.updated_at""",
            (low, high, user["id"], now, now),
        )
        conn.commit()
        return {"ok": True, "relationship": "request_sent",
                "message": f"Friend request sent to {other['username']}."}
    finally:
        conn.close()


@router.get("/friends")
def list_friends(authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        rows = conn.execute(
            """SELECT f.id AS fid, f.status, f.requester_id, u.*
               FROM friendships f
               JOIN users u ON u.id = CASE WHEN f.user_low = ? THEN f.user_high
                                           ELSE f.user_low END
               WHERE (f.user_low = ? OR f.user_high = ?) AND f.status != 'declined'
               ORDER BY u.username""",
            (user["id"], user["id"], user["id"]),
        ).fetchall()
        friends, incoming, outgoing = [], [], []
        for r in rows:
            entry = _public_user(r)
            entry["friendship_id"] = r["fid"]
            if r["status"] == "accepted":
                entry["relationship"] = "friends"
                friends.append(entry)
            elif r["requester_id"] == user["id"]:
                entry["relationship"] = "request_sent"
                outgoing.append(entry)
            else:
                entry["relationship"] = "request_received"
                incoming.append(entry)
        blocked = conn.execute(
            """SELECT u.* FROM blocks b JOIN users u ON u.id = b.blocked_id
               WHERE b.blocker_id = ? ORDER BY u.username""",
            (user["id"],),
        ).fetchall()
        return {"ok": True, "friends": friends, "incoming": incoming,
                "outgoing": outgoing,
                "blocked": [_public_user(r, "blocked") for r in blocked]}
    finally:
        conn.close()


def _friendship_or_404(conn: sqlite3.Connection, fid: int, user_id: int) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM friendships WHERE id = ?", (fid,)).fetchone()
    if row is None or user_id not in (row["user_low"], row["user_high"]):
        raise HTTPException(404, "Friend request not found.")
    return row


@router.post("/friends/{fid}/accept")
def accept_request(fid: int, authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        row = _friendship_or_404(conn, fid, user["id"])
        if row["status"] != "pending" or row["requester_id"] == user["id"]:
            raise HTTPException(409, "This request cannot be accepted.")
        conn.execute(
            "UPDATE friendships SET status = 'accepted', updated_at = ? WHERE id = ?",
            (time.time(), fid),
        )
        conn.commit()
        return {"ok": True, "relationship": "friends"}
    finally:
        conn.close()


@router.post("/friends/{fid}/decline")
def decline_request(fid: int, authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        row = _friendship_or_404(conn, fid, user["id"])
        if row["status"] != "pending":
            raise HTTPException(409, "This request is no longer pending.")
        conn.execute(
            "UPDATE friendships SET status = 'declined', updated_at = ? WHERE id = ?",
            (time.time(), fid),
        )
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


@router.post("/friends/{other_id}/block")
def block_user(other_id: int, authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    if other_id == user["id"]:
        raise HTTPException(400, "You cannot block yourself.")
    conn = _db()
    try:
        if conn.execute("SELECT 1 FROM users WHERE id = ?", (other_id,)).fetchone() is None:
            raise HTTPException(404, "User not found.")
        conn.execute(
            "INSERT OR IGNORE INTO blocks(blocker_id, blocked_id, created_at) VALUES (?,?,?)",
            (user["id"], other_id, time.time()),
        )
        low, high = _pair(user["id"], other_id)
        conn.execute("DELETE FROM friendships WHERE user_low = ? AND user_high = ?",
                     (low, high))
        conn.commit()
        _end_calls_between(user["id"], other_id)
        _end_listen_between(user["id"], other_id)
        return {"ok": True, "relationship": "blocked"}
    finally:
        conn.close()


@router.post("/friends/{other_id}/unblock")
def unblock_user(other_id: int, authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        conn.execute("DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?",
                     (user["id"], other_id))
        conn.commit()
        return {"ok": True, "relationship": "none"}
    finally:
        conn.close()


class ReportIn(BaseModel):
    user_id: int
    message_id: int | None = None
    group_message_id: int | None = None
    reason: str = Field(default="", max_length=300)


@router.post("/report")
def report(body: ReportIn, authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        if conn.execute("SELECT 1 FROM users WHERE id = ?", (body.user_id,)).fetchone() is None:
            raise HTTPException(404, "User not found.")
        # Keep report metadata only: a message id is stored only while
        # that message still exists (it disappears after 24 hours, and
        # the purge clears message_id on older reports).
        message_id = body.message_id
        if message_id is not None and conn.execute(
                "SELECT 1 FROM messages WHERE id = ?",
                (message_id,)).fetchone() is None:
            message_id = None
        group_message_id = body.group_message_id
        if group_message_id is not None:
            grow = conn.execute(
                "SELECT sender_id FROM group_messages WHERE id = ?",
                (group_message_id,)).fetchone()
            if grow is None or grow["sender_id"] != body.user_id:
                group_message_id = None
        conn.execute(
            "INSERT INTO reports(reporter_id, reported_id, message_id,"
            " group_message_id, reason, created_at) VALUES (?,?,?,?,?,?)",
            (user["id"], body.user_id, message_id, group_message_id,
             body.reason.strip(), time.time()),
        )
        conn.commit()
        return {"ok": True, "message": "Thanks — report saved for review. You can also block this user."}
    finally:
        conn.close()


# ------------------------------------------------------------------- chat
# Unlimited messages per day. Only an anti-spam burst cap applies.
_burst: dict[int, deque] = defaultdict(deque)
_burst_lock = threading.Lock()


def _burst_check(user_id: int) -> None:
    now = time.time()
    with _burst_lock:
        q = _burst[user_id]
        while q and q[0] < now - 60:
            q.popleft()
        if len(q) >= BURST_PER_MINUTE:
            raise HTTPException(
                429,
                "You're sending messages very fast — please wait a few seconds. "
                "(There is no daily limit.)",
            )
        q.append(now)


def _require_friends(conn: sqlite3.Connection, me_id: int, other_id: int) -> sqlite3.Row:
    other = conn.execute("SELECT * FROM users WHERE id = ?", (other_id,)).fetchone()
    if other is None:
        raise HTTPException(404, "User not found.")
    if _is_blocked_either(conn, me_id, other_id):
        raise HTTPException(403, "Chat is unavailable with this user.")
    if _relationship(conn, me_id, other_id) != "friends":
        raise HTTPException(
            403, "You can chat only after they accept your friend request.")
    return other



# ------------------------------------------------------------- GIF picker
# Attachments are not allowed in chat — no files, images, videos or
# documents, and no user-supplied GIF/media URLs. The only visual
# messages are GIFs picked from the built-in original catalog
# (app/gifs.py); the server accepts catalog ids only.
ATTACHMENT_MESSAGE = (
    "Attachments aren't allowed in Wersely chat — no files, images, "
    "videos or documents. You can send text, or pick a GIF from the "
    "built-in GIF picker."
)
_ATTACHMENT_FIELDS = {
    "attachment", "attachments", "file", "files", "image", "images",
    "video", "videos", "document", "documents", "media", "photo",
    "audio", "voice", "url", "gif_url", "image_url", "media_url",
    "data", "data_url", "base64", "blob", "upload",
}
_MEDIA_IN_TEXT_RE = re.compile(
    r"(data\s*:\s*(?:image|video|audio|application)/|blob\s*:|"
    r"!\[[^\]]*\]\([^)]+\)|<\s*(?:img|video|audio|source|iframe)\b|"
    r"https?://\S+\.(?:gif|png|jpe?g|webp|mp4|mov|webm|pdf|docx?|xlsx?|"
    r"pptx?|zip)(?:\?\S*)?|\b\S+\.(?:gif|mp4|webm)\b)", re.I)
_BASE64_BLOB_RE = re.compile(r"[A-Za-z0-9+/=_-]{160,}")


def _looks_like_attachment(text: str) -> bool:
    if _MEDIA_IN_TEXT_RE.search(text):
        return True
    # Long unbroken base64-looking blob = pasted file data, not a message.
    return bool(_BASE64_BLOB_RE.search(text.replace(" ", "")))


def _message_view(row) -> dict:
    kind = _col(row, "kind", "text") or "text"
    gif_id = _col(row, "gif_id")
    gif = GIF_BY_ID.get(gif_id) if gif_id else None
    return {
        "id": row["id"], "sender_id": row["sender_id"],
        "recipient_id": row["recipient_id"],
        "kind": kind if gif else "text",
        "body": row["body"], "gif_id": gif_id if gif else None,
        "gif": ({"id": gif["id"], "title": gif["title"],
                 "category": gif["category"], "url": gif["url"]}
                if gif else None),
        "created_at": row["created_at"],
        "expires_at": row["created_at"] + MESSAGE_TTL_SECONDS,
    }


@router.get("/gifs")
def gif_catalog(authorization: str | None = Header(default=None)):
    """Built-in original GIF picker catalog (picker-only, no uploads)."""
    _current_user(authorization)
    return {"ok": True, "categories": GIF_CATEGORIES,
            "gifs": GIF_CATALOG,
            "note": "Original Wersely GIFs only. Attachments and "
                    "user-supplied GIF/media URLs are not allowed."}


@router.get("/gifs/{gif_id}.svg")
def gif_asset(gif_id: str):
    gif = GIF_BY_ID.get(gif_id)
    if gif is None:
        raise HTTPException(404, "GIF not found in the Wersely catalog.")
    return Response(content=render_gif_svg(gif),
                    media_type="image/svg+xml",
                    headers={"Cache-Control": "public, max-age=86400"})


def _enforce_moderation(conn, user, text: str,
                        flag_reporter_id: int) -> None:
    """Same server-side safety filter for 1:1 and group chat:
    blocked text is never stored/delivered; strikes/mutes apply.
    Raises HTTPException when blocked (or the sender is muted)."""
    now = time.time()
    if user["muted_until"] > now:
        mins = max(1, round((user["muted_until"] - now) / 60))
        raise HTTPException(
            403,
            f"Chat is paused for about {mins} more minute(s) after "
            "repeated blocked messages. Please keep it kind when "
            "you return.")
    category = moderate(text) if text else None
    if category is not None:
        # The violating message is never stored and never delivered.
        conn.execute(
            "INSERT INTO moderation_log(user_id, category, created_at) VALUES (?,?,?)",
            (user["id"], category, now),
        )
        if category == "self_harm_support":
            conn.commit()
            raise HTTPException(
                403,
                "That message was not sent. If you are struggling, you are "
                "not alone — please talk to someone you trust or a helpline: "
                "India Tele-MANAS 14416 · US/Canada 988 · UK/Ireland "
                "Samaritans 116 123 · worldwide findahelpline.org. "
                "You matter, and support is available right now.",
            )
        if category == "child_safety":
            # Zero tolerance: immediate long mute + auto-flag for review.
            conn.execute(
                "UPDATE users SET strikes = 0, mute_count = mute_count + 1,"
                " muted_until = ? WHERE id = ?",
                (now + SEVERE_MUTE_SECONDS, user["id"]),
            )
            conn.execute(
                "INSERT INTO reports(reporter_id, reported_id, message_id,"
                " reason, created_at) VALUES (?,?,NULL,?,?)",
                (flag_reporter_id, user["id"],
                 "AUTO-FLAG: child-safety filter blocked a message; "
                 "account muted pending owner review.", now),
            )
            conn.commit()
            raise HTTPException(
                403,
                "Message blocked and flagged for review. Sexual content "
                "involving minors is strictly prohibited on Wersely. "
                "Chat has been paused on your account.",
            )
        strikes = user["strikes"] + 1
        muted_until = user["muted_until"]
        mute_count = user["mute_count"]
        note = ""
        if strikes >= 3:
            duration = MUTE_DURATIONS[min(mute_count, len(MUTE_DURATIONS) - 1)]
            muted_until = now + duration
            mute_count += 1
            strikes = 0
            note = (f" That was strike 3 — chat is paused for "
                    f"{'1 hour' if duration == 3600 else '24 hours' if duration == 86400 else '7 days'}.")
        conn.execute(
            "UPDATE users SET strikes = ?, mute_count = ?, muted_until = ? WHERE id = ?",
            (strikes, mute_count, muted_until, user["id"]),
        )
        conn.commit()
        if category.startswith("personal_"):
            reason = (
                "For your safety, sharing personal contact, financial or "
                "ID information isn't allowed on Wersely — no phone "
                "numbers, emails, bank/card/OTP details, government IDs "
                "or home addresses. Social handles can only be shared "
                "through 'Exchange socials' when both people agree."
            )
        elif category.startswith("illegal_") or category == "self_harm_encouragement":
            reason = (
                "That message appears to involve illegal or harmful "
                "activity, which is prohibited on Wersely."
            )
        else:
            reason = "It looks offensive."
        raise HTTPException(
            403,
            f"Message blocked and not sent. {reason} "
            f"Strike {strikes if strikes else 3} of 3.{note} "
            "Please keep Wersely safe and kind for everyone.",
        )

class MessageIn(BaseModel):
    model_config = ConfigDict(extra="allow")
    body: str | None = Field(default=None, max_length=2000)
    gif_id: str | None = Field(default=None, max_length=80)



@router.post("/chat/{other_id}")
def send_message(other_id: int, body: MessageIn,
                 authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    extra = set(body.model_extra or {})
    if extra:
        raise HTTPException(400, ATTACHMENT_MESSAGE)
    text = (body.body or "").strip()
    gif = GIF_BY_ID.get(body.gif_id) if body.gif_id else None
    if body.gif_id and gif is None:
        raise HTTPException(
            400, "That GIF isn't in the Wersely picker. " + ATTACHMENT_MESSAGE)
    if bool(text) == bool(gif):
        raise HTTPException(
            400, "Send either a text message or one GIF from the picker.")
    if text and _looks_like_attachment(text):
        raise HTTPException(400, ATTACHMENT_MESSAGE)
    conn = _db()
    try:
        _require_friends(conn, user["id"], other_id)
        now = time.time()
        _enforce_moderation(conn, user, text, other_id)
        _burst_check(user["id"])
        kind = "gif" if gif else "text"
        stored_body = f"🎞️ GIF · {gif['title']}" if gif else text
        cur = conn.execute(
            "INSERT INTO messages(sender_id, recipient_id, body, kind, gif_id,"
            " created_at) VALUES (?,?,?,?,?,?)",
            (user["id"], other_id, stored_body, kind,
             gif["id"] if gif else None, now),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM messages WHERE id = ?",
                           (cur.lastrowid,)).fetchone()
        return {"ok": True, "message": _message_view(row)}
    finally:
        conn.close()


@router.get("/chat/{other_id}")
def list_messages(other_id: int, after_id: int = 0, limit: int = 100,
                  authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    limit = max(1, min(limit, 500))
    conn = _db()
    try:
        other = _require_friends(conn, user["id"], other_id)
        cutoff = time.time() - MESSAGE_TTL_SECONDS
        if after_id:
            rows = conn.execute(
                """SELECT * FROM messages
                   WHERE ((sender_id = ? AND recipient_id = ?)
                       OR (sender_id = ? AND recipient_id = ?))
                     AND id > ? AND created_at > ?
                   ORDER BY id ASC LIMIT ?""",
                (user["id"], other_id, other_id, user["id"], after_id,
                 cutoff, limit),
            ).fetchall()
        else:
            rows = conn.execute(
                """SELECT * FROM (
                       SELECT * FROM messages
                       WHERE ((sender_id = ? AND recipient_id = ?)
                          OR (sender_id = ? AND recipient_id = ?))
                         AND created_at > ?
                       ORDER BY id DESC LIMIT ?
                   ) ORDER BY id ASC""",
                (user["id"], other_id, other_id, user["id"], cutoff, limit),
            ).fetchall()
        reactions = _reactions_for(conn, [r["id"] for r in rows],
                                   user["id"])
        messages = []
        for r in rows:
            view = _message_view(r)
            view["reactions"] = reactions.get(r["id"], [])
            messages.append(view)
        return {
            "ok": True,
            "with": _public_user(other, "friends"),
            "messages_per_day": "unlimited",
            "message_ttl_hours": MESSAGE_TTL_SECONDS // 3600,
            "reaction_emojis": REACTION_EMOJIS,
            "messages": messages,
        }
    finally:
        conn.close()


@router.get("/conversations")
def conversations(authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        cutoff = time.time() - MESSAGE_TTL_SECONDS
        rows = conn.execute(
            """SELECT f.id AS fid, u.*,
                      (SELECT body FROM messages m
                        WHERE ((m.sender_id = ? AND m.recipient_id = u.id)
                           OR (m.sender_id = u.id AND m.recipient_id = ?))
                          AND m.created_at > ?
                        ORDER BY m.id DESC LIMIT 1) AS last_body,
                      (SELECT created_at FROM messages m
                        WHERE ((m.sender_id = ? AND m.recipient_id = u.id)
                           OR (m.sender_id = u.id AND m.recipient_id = ?))
                          AND m.created_at > ?
                        ORDER BY m.id DESC LIMIT 1) AS last_at,
                      (SELECT id FROM messages m
                        WHERE ((m.sender_id = ? AND m.recipient_id = u.id)
                           OR (m.sender_id = u.id AND m.recipient_id = ?))
                          AND m.created_at > ?
                        ORDER BY m.id DESC LIMIT 1) AS last_message_id,
                      (SELECT sender_id FROM messages m
                        WHERE ((m.sender_id = ? AND m.recipient_id = u.id)
                           OR (m.sender_id = u.id AND m.recipient_id = ?))
                          AND m.created_at > ?
                        ORDER BY m.id DESC LIMIT 1) AS last_sender_id
               FROM friendships f
               JOIN users u ON u.id = CASE WHEN f.user_low = ? THEN f.user_high
                                           ELSE f.user_low END
               WHERE (f.user_low = ? OR f.user_high = ?) AND f.status = 'accepted'
               ORDER BY last_at DESC, u.username""",
            (user["id"], user["id"], cutoff,
             user["id"], user["id"], cutoff,
             user["id"], user["id"], cutoff,
             user["id"], user["id"], cutoff,
             user["id"], user["id"], user["id"]),
        ).fetchall()
        out = []
        for r in rows:
            entry = _public_user(r, "friends")
            entry["friendship_id"] = r["fid"]
            entry["last_message"] = r["last_body"]
            entry["last_at"] = r["last_at"]
            # Lets the in-app message toast detect genuinely new incoming
            # messages (and ignore your own / already-seen ones).
            entry["last_message_id"] = r["last_message_id"]
            entry["last_sender_id"] = r["last_sender_id"]
            out.append(entry)
        groups = _group_list(conn, user["id"])
        return {"ok": True, "me_id": user["id"], "conversations": out,
                "groups": groups,
                "messages_per_day": "unlimited",
                "message_ttl_hours": MESSAGE_TTL_SECONDS // 3600}
    finally:
        conn.close()



# ------------------------------------------------------------ group chat
# Live group chat between accepted friends. Same rules as 1:1 chat:
# text + built-in GIFs only (no attachments/links), server-side
# moderation + personal-data blocking before delivery, reactions,
# message popups, and every message auto-deletes after 24 hours.
# Blocking/reporting stay individual: messages from someone you blocked
# are hidden from you in groups too, and you can report a group message
# (metadata only, cleared when the message expires).
GROUP_MAX_MEMBERS = 50
GROUP_MAX_OWNED = 20
GROUP_EMOJIS = ["👥", "🎉", "🔥", "💬", "🌟", "🎮", "📚", "🏏", "🎵",
                "❤️", "😂", "🚀", "🌈", "🍕", "⚽", "🎓", "💼", "🏠"]


def _group_or_404(conn, group_id: int):
    row = conn.execute("SELECT * FROM group_chats WHERE id = ?",
                       (group_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "Group not found.")
    return row


def _group_role(conn, group_id: int, user_id: int) -> str | None:
    row = conn.execute(
        "SELECT role FROM group_members WHERE group_id = ? AND user_id = ?",
        (group_id, user_id)).fetchone()
    return row["role"] if row else None


def _require_group_member(conn, group_id: int, user_id: int) -> str:
    _group_or_404(conn, group_id)
    role = _group_role(conn, group_id, user_id)
    if role is None:
        raise HTTPException(403, "You are not a member of this group.")
    return role


def _blocked_ids(conn, user_id: int) -> set[int]:
    return {r[0] for r in conn.execute(
        "SELECT blocked_id FROM blocks WHERE blocker_id = ?", (user_id,))}


def _group_view(conn, group, me_id: int) -> dict:
    cutoff = time.time() - MESSAGE_TTL_SECONDS
    blocked = _blocked_ids(conn, me_id)
    members = conn.execute(
        "SELECT u.*, gm.role FROM group_members gm"
        " JOIN users u ON u.id = gm.user_id WHERE gm.group_id = ?"
        " ORDER BY CASE gm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1"
        " ELSE 2 END, gm.joined_at",
        (group["id"],)).fetchall()
    last = conn.execute(
        "SELECT * FROM group_messages WHERE group_id = ?"
        " AND created_at > ? ORDER BY id DESC LIMIT 20",
        (group["id"], cutoff)).fetchall()
    last_visible = next(
        (m for m in last if m["sender_id"] not in blocked), None)
    read_row = conn.execute(
        "SELECT last_read_message_id FROM group_reads"
        " WHERE group_id = ? AND user_id = ?",
        (group["id"], me_id)).fetchone()
    last_read = read_row["last_read_message_id"] if read_row else 0
    unread = conn.execute(
        "SELECT COUNT(*) c FROM group_messages WHERE group_id = ?"
        " AND id > ? AND sender_id != ? AND created_at > ?",
        (group["id"], last_read, me_id, cutoff)).fetchone()["c"]
    if blocked:
        marks = ",".join("?" * len(blocked))
        unread -= conn.execute(
            f"SELECT COUNT(*) c FROM group_messages WHERE group_id = ?"
            f" AND id > ? AND created_at > ?"
            f" AND sender_id IN ({marks})",
            (group["id"], last_read, cutoff, *blocked)).fetchone()["c"]
    sender_name = None
    if last_visible is not None:
        srow = conn.execute("SELECT username FROM users WHERE id = ?",
                            (last_visible["sender_id"],)).fetchone()
        sender_name = srow["username"] if srow else None
    return {
        "id": group["id"], "name": group["name"],
        "emoji": group["emoji"], "owner_id": group["owner_id"],
        "my_role": _group_role(conn, group["id"], me_id),
        "member_count": len(members),
        "members": [{**_public_user(m), "role": m["role"]}
                    for m in members],
        "unread_count": max(0, unread),
        "last_message": last_visible["body"] if last_visible else None,
        "last_message_id": last_visible["id"] if last_visible else None,
        "last_sender_id": (last_visible["sender_id"]
                           if last_visible else None),
        "last_sender_username": sender_name,
        "last_at": last_visible["created_at"] if last_visible else None,
        "created_at": group["created_at"],
    }


def _group_list(conn, me_id: int) -> list[dict]:
    rows = conn.execute(
        "SELECT g.* FROM group_chats g JOIN group_members gm"
        " ON gm.group_id = g.id WHERE gm.user_id = ?",
        (me_id,)).fetchall()
    views = [_group_view(conn, g, me_id) for g in rows]
    views.sort(key=lambda v: (v["last_at"] or v["created_at"]),
               reverse=True)
    return views


def _clean_group_name(name: str) -> str:
    name = " ".join((name or "").split()).strip()
    if not (2 <= len(name) <= 60):
        raise HTTPException(400, "Group name must be 2–60 characters.")
    if _looks_like_attachment(name) or moderate(name) is not None:
        raise HTTPException(
            400, "That group name isn't allowed — no offensive words, "
                 "phone numbers, emails or links.")
    return name


def _check_addable_friend(conn, me_id: int, other_id: int) -> None:
    if other_id == me_id:
        raise HTTPException(400, "You are already in the group.")
    _require_friends(conn, me_id, other_id)


class GroupIn(BaseModel):
    name: str = Field(max_length=80)
    emoji: str = Field(default="👥", max_length=8)
    # Paid owners may create groups of up to 100 members (99 invitees);
    # create_group enforces the free/paid cap for the actual owner.
    member_ids: list[int] = Field(default_factory=list, max_length=99)


@router.post("/groups")
def create_group(body: GroupIn,
                 authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    name = _clean_group_name(body.name)
    emoji = (body.emoji or "👥").strip() or "👥"
    if emoji not in GROUP_EMOJIS:
        raise HTTPException(400, "Pick a group emoji from the list.")
    member_ids = list(dict.fromkeys(
        i for i in body.member_ids if i != user["id"]))
    max_members = (100 if _premium_tier_of(user) else GROUP_MAX_MEMBERS)
    if len(member_ids) + 1 > max_members:
        raise HTTPException(400, "Groups can have at most "
                                 f"{max_members} members.")
    conn = _db()
    try:
        owned = conn.execute(
            "SELECT COUNT(*) c FROM group_chats WHERE owner_id = ?",
            (user["id"],)).fetchone()["c"]
        max_owned = 40 if _premium_tier_of(user) else GROUP_MAX_OWNED
        if owned >= max_owned:
            raise HTTPException(429, "You own too many groups — delete "
                                     "one before creating another.")
        for mid in member_ids:
            _check_addable_friend(conn, user["id"], mid)
        now = time.time()
        cur = conn.execute(
            "INSERT INTO group_chats(name, emoji, owner_id, created_at)"
            " VALUES (?,?,?,?)", (name, emoji, user["id"], now))
        gid = cur.lastrowid
        conn.execute(
            "INSERT INTO group_members(group_id, user_id, role, joined_at)"
            " VALUES (?,?,?,?)", (gid, user["id"], "owner", now))
        for mid in member_ids:
            conn.execute(
                "INSERT INTO group_members(group_id, user_id, role,"
                " joined_at) VALUES (?,?,?,?)", (gid, mid, "member", now))
            conn.execute(
                "INSERT OR IGNORE INTO group_reads(group_id, user_id,"
                " last_read_message_id) VALUES (?,?,0)", (gid, mid))
        conn.execute(
            "INSERT OR IGNORE INTO group_reads(group_id, user_id,"
            " last_read_message_id) VALUES (?,?,0)", (gid, user["id"]))
        conn.commit()
        return {"ok": True,
                "group": _group_view(conn, _group_or_404(conn, gid),
                                     user["id"])}
    finally:
        conn.close()


@router.get("/groups")
def list_groups(authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        return {"ok": True, "me_id": user["id"],
                "groups": _group_list(conn, user["id"]),
                "group_emojis": GROUP_EMOJIS,
                "message_ttl_hours": MESSAGE_TTL_SECONDS // 3600}
    finally:
        conn.close()


@router.get("/groups/{group_id}")
def group_detail(group_id: int,
                 authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        _require_group_member(conn, group_id, user["id"])
        return {"ok": True,
                "group": _group_view(conn, _group_or_404(conn, group_id),
                                     user["id"])}
    finally:
        conn.close()


class GroupAddIn(BaseModel):
    user_id: int


@router.post("/groups/{group_id}/members")
def add_group_member(group_id: int, body: GroupAddIn,
                     authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        role = _require_group_member(conn, group_id, user["id"])
        if role not in ("owner", "admin"):
            raise HTTPException(403, "Only the group owner or an admin "
                                     "can add members.")
        if _group_role(conn, group_id, body.user_id) is not None:
            raise HTTPException(409, "They are already in this group.")
        count = conn.execute(
            "SELECT COUNT(*) c FROM group_members WHERE group_id = ?",
            (group_id,)).fetchone()["c"]
        # The member cap follows the group owner's plan, matching the
        # advertised paid benefit (100) vs free cap (50).
        owner = conn.execute(
            "SELECT u.* FROM group_chats g JOIN users u"
            " ON u.id = g.owner_id WHERE g.id = ?",
            (group_id,)).fetchone()
        max_members = (100 if owner and _premium_tier_of(owner)
                       else GROUP_MAX_MEMBERS)
        if count >= max_members:
            raise HTTPException(400, "This group is full "
                                     f"({max_members} members).")
        _check_addable_friend(conn, user["id"], body.user_id)
        now = time.time()
        conn.execute(
            "INSERT INTO group_members(group_id, user_id, role, joined_at)"
            " VALUES (?,?,?,?)", (group_id, body.user_id, "member", now))
        conn.execute(
            "INSERT OR IGNORE INTO group_reads(group_id, user_id,"
            " last_read_message_id) VALUES (?,?,0)",
            (group_id, body.user_id))
        conn.commit()
        return {"ok": True,
                "group": _group_view(conn, _group_or_404(conn, group_id),
                                     user["id"])}
    finally:
        conn.close()


class GroupRoleIn(BaseModel):
    user_id: int
    role: str = Field(max_length=10)


@router.post("/groups/{group_id}/role")
def set_group_role(group_id: int, body: GroupRoleIn,
                   authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    if body.role not in ("admin", "member"):
        raise HTTPException(400, "Role must be admin or member.")
    conn = _db()
    try:
        if _require_group_member(conn, group_id, user["id"]) != "owner":
            raise HTTPException(403, "Only the group owner can change "
                                     "roles.")
        target = _group_role(conn, group_id, body.user_id)
        if target is None:
            raise HTTPException(404, "That person is not in this group.")
        if target == "owner":
            raise HTTPException(400, "The owner's role cannot change.")
        conn.execute(
            "UPDATE group_members SET role = ? WHERE group_id = ?"
            " AND user_id = ?", (body.role, group_id, body.user_id))
        conn.commit()
        return {"ok": True,
                "group": _group_view(conn, _group_or_404(conn, group_id),
                                     user["id"])}
    finally:
        conn.close()


@router.post("/groups/{group_id}/remove/{member_id}")
def remove_group_member(group_id: int, member_id: int,
                        authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        role = _require_group_member(conn, group_id, user["id"])
        if role not in ("owner", "admin"):
            raise HTTPException(403, "Only the group owner or an admin "
                                     "can remove members.")
        target = _group_role(conn, group_id, member_id)
        if target is None:
            raise HTTPException(404, "That person is not in this group.")
        if target == "owner":
            raise HTTPException(400, "The group owner cannot be removed.")
        if role == "admin" and target == "admin":
            raise HTTPException(403, "Admins cannot remove other admins — "
                                     "ask the group owner.")
        conn.execute(
            "DELETE FROM group_members WHERE group_id = ? AND user_id = ?",
            (group_id, member_id))
        conn.execute(
            "DELETE FROM group_reads WHERE group_id = ? AND user_id = ?",
            (group_id, member_id))
        conn.commit()
        return {"ok": True,
                "group": _group_view(conn, _group_or_404(conn, group_id),
                                     user["id"])}
    finally:
        conn.close()


def _delete_group_rows(conn, group_id: int) -> None:
    conn.execute(
        "DELETE FROM group_reactions WHERE group_message_id IN"
        " (SELECT id FROM group_messages WHERE group_id = ?)", (group_id,))
    conn.execute(
        "UPDATE reports SET group_message_id = NULL WHERE"
        " group_message_id IN (SELECT id FROM group_messages"
        " WHERE group_id = ?)", (group_id,))
    conn.execute("DELETE FROM group_messages WHERE group_id = ?",
                 (group_id,))
    conn.execute("DELETE FROM group_reads WHERE group_id = ?",
                 (group_id,))
    conn.execute("DELETE FROM group_members WHERE group_id = ?",
                 (group_id,))
    conn.execute("DELETE FROM group_chats WHERE id = ?", (group_id,))


@router.post("/groups/{group_id}/leave")
def leave_group(group_id: int,
                authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        role = _require_group_member(conn, group_id, user["id"])
        group = _group_or_404(conn, group_id)
        if role == "owner":
            nxt = conn.execute(
                "SELECT user_id FROM group_members WHERE group_id = ?"
                " AND user_id != ? ORDER BY"
                " CASE role WHEN 'admin' THEN 0 ELSE 1 END, joined_at"
                " LIMIT 1", (group_id, user["id"])).fetchone()
            if nxt is None:
                _delete_group_rows(conn, group_id)
                conn.commit()
                return {"ok": True, "deleted": True,
                        "message": "You were the only member, so the "
                                   "group was deleted."}
            conn.execute(
                "UPDATE group_chats SET owner_id = ? WHERE id = ?",
                (nxt["user_id"], group_id))
            conn.execute(
                "UPDATE group_members SET role = 'owner'"
                " WHERE group_id = ? AND user_id = ?",
                (group_id, nxt["user_id"]))
        conn.execute(
            "DELETE FROM group_members WHERE group_id = ? AND user_id = ?",
            (group_id, user["id"]))
        conn.execute(
            "DELETE FROM group_reads WHERE group_id = ? AND user_id = ?",
            (group_id, user["id"]))
        conn.commit()
        return {"ok": True, "deleted": False,
                "message": f"You left {group['name']}."}
    finally:
        conn.close()


@router.delete("/groups/{group_id}")
def delete_group(group_id: int,
                 authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        if _require_group_member(conn, group_id, user["id"]) != "owner":
            raise HTTPException(403, "Only the group owner can delete "
                                     "the group.")
        _delete_group_rows(conn, group_id)
        conn.commit()
        return {"ok": True, "deleted": True}
    finally:
        conn.close()


def _group_message_view(row, sender: dict | None = None) -> dict:
    kind = _col(row, "kind", "text") or "text"
    gif_id = _col(row, "gif_id")
    gif = GIF_BY_ID.get(gif_id) if gif_id else None
    return {
        "id": row["id"], "group_id": row["group_id"],
        "sender_id": row["sender_id"],
        "sender": sender,
        "kind": kind if gif else "text",
        "body": row["body"], "gif_id": gif_id if gif else None,
        "gif": ({"id": gif["id"], "title": gif["title"],
                 "category": gif["category"], "url": gif["url"]}
                if gif else None),
        "created_at": row["created_at"],
        "expires_at": row["created_at"] + MESSAGE_TTL_SECONDS,
    }


def _group_reactions_for(conn, message_ids: list[int],
                         me_id: int) -> dict[int, list[dict]]:
    if not message_ids:
        return {}
    marks = ",".join("?" * len(message_ids))
    rows = conn.execute(
        f"""SELECT r.group_message_id AS mid, r.emoji, r.user_id,
                   u.username, u.dp_sticker
            FROM group_reactions r JOIN users u ON u.id = r.user_id
            WHERE r.group_message_id IN ({marks})
            ORDER BY r.created_at""",
        message_ids).fetchall()
    out: dict[int, dict[str, dict]] = {}
    for r in rows:
        bucket = out.setdefault(r["mid"], {})
        entry = bucket.setdefault(r["emoji"], {
            "emoji": r["emoji"], "count": 0, "users": [], "mine": False})
        entry["count"] += 1
        entry["users"].append({"id": r["user_id"],
                               "username": r["username"],
                               "dp_sticker": r["dp_sticker"]})
        if r["user_id"] == me_id:
            entry["mine"] = True
    return {mid: list(b.values()) for mid, b in out.items()}


@router.post("/groups/{group_id}/messages")
def send_group_message(group_id: int, body: MessageIn,
                       authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    extra = set(body.model_extra or {})
    if extra:
        raise HTTPException(400, ATTACHMENT_MESSAGE)
    text = (body.body or "").strip()
    gif = GIF_BY_ID.get(body.gif_id) if body.gif_id else None
    if body.gif_id and gif is None:
        raise HTTPException(
            400, "That GIF isn't in the Wersely picker. "
                 + ATTACHMENT_MESSAGE)
    if bool(text) == bool(gif):
        raise HTTPException(
            400, "Send either a text message or one GIF from the picker.")
    if text and _looks_like_attachment(text):
        raise HTTPException(400, ATTACHMENT_MESSAGE)
    conn = _db()
    try:
        _require_group_member(conn, group_id, user["id"])
        group = _group_or_404(conn, group_id)
        # Identical moderation/personal-data blocking + strikes as 1:1.
        _enforce_moderation(conn, user, text, group["owner_id"])
        _burst_check(user["id"])
        now = time.time()
        kind = "gif" if gif else "text"
        stored_body = f"🎞️ GIF · {gif['title']}" if gif else text
        cur = conn.execute(
            "INSERT INTO group_messages(group_id, sender_id, body, kind,"
            " gif_id, created_at) VALUES (?,?,?,?,?,?)",
            (group_id, user["id"], stored_body, kind,
             gif["id"] if gif else None, now))
        conn.execute(
            "INSERT INTO group_reads(group_id, user_id,"
            " last_read_message_id) VALUES (?,?,?)"
            " ON CONFLICT(group_id, user_id) DO UPDATE SET"
            " last_read_message_id = excluded.last_read_message_id",
            (group_id, user["id"], cur.lastrowid))
        conn.commit()
        row = conn.execute("SELECT * FROM group_messages WHERE id = ?",
                           (cur.lastrowid,)).fetchone()
        view = _group_message_view(row, _public_user(user))
        view["reactions"] = []
        return {"ok": True, "message": view}
    finally:
        conn.close()


@router.get("/groups/{group_id}/messages")
def list_group_messages(group_id: int, after_id: int = 0,
                        limit: int = 100,
                        authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    limit = max(1, min(limit, 500))
    conn = _db()
    try:
        _require_group_member(conn, group_id, user["id"])
        group = _group_or_404(conn, group_id)
        cutoff = time.time() - MESSAGE_TTL_SECONDS
        blocked = _blocked_ids(conn, user["id"])
        if after_id:
            rows = conn.execute(
                "SELECT * FROM group_messages WHERE group_id = ?"
                " AND id > ? AND created_at > ? ORDER BY id ASC LIMIT ?",
                (group_id, after_id, cutoff, limit)).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM (SELECT * FROM group_messages"
                " WHERE group_id = ? AND created_at > ?"
                " ORDER BY id DESC LIMIT ?) ORDER BY id ASC",
                (group_id, cutoff, limit)).fetchall()
        # Individual block: their group messages stay hidden from you.
        rows = [r for r in rows if r["sender_id"] not in blocked]
        senders = {}
        for r in rows:
            if r["sender_id"] not in senders:
                srow = conn.execute("SELECT * FROM users WHERE id = ?",
                                    (r["sender_id"],)).fetchone()
                senders[r["sender_id"]] = (
                    _public_user(srow) if srow else None)
        reactions = _group_reactions_for(conn, [r["id"] for r in rows],
                                         user["id"])
        messages = []
        for r in rows:
            view = _group_message_view(r, senders.get(r["sender_id"]))
            view["reactions"] = reactions.get(r["id"], [])
            messages.append(view)
        if rows:
            conn.execute(
                "INSERT INTO group_reads(group_id, user_id,"
                " last_read_message_id) VALUES (?,?,?)"
                " ON CONFLICT(group_id, user_id) DO UPDATE SET"
                " last_read_message_id = MAX(last_read_message_id,"
                " excluded.last_read_message_id)",
                (group_id, user["id"], rows[-1]["id"]))
            conn.commit()
        return {
            "ok": True,
            "group": _group_view(conn, group, user["id"]),
            "messages_per_day": "unlimited",
            "message_ttl_hours": MESSAGE_TTL_SECONDS // 3600,
            "reaction_emojis": REACTION_EMOJIS,
            "messages": messages,
        }
    finally:
        conn.close()


def _group_reaction_message(conn, me_id: int, group_id: int,
                            message_id: int):
    _require_group_member(conn, group_id, me_id)
    row = conn.execute(
        "SELECT * FROM group_messages WHERE id = ? AND group_id = ?",
        (message_id, group_id)).fetchone()
    if row is None or row["created_at"] <= time.time() - MESSAGE_TTL_SECONDS:
        raise HTTPException(404, "Message not found (it may have "
                                 "disappeared after 24 hours).")
    if row["sender_id"] in _blocked_ids(conn, me_id):
        raise HTTPException(404, "Message not found.")
    return row


class GroupReactionIn(BaseModel):
    emoji: str = Field(max_length=8)


@router.post("/groups/{group_id}/messages/{message_id}/reactions")
def set_group_reaction(group_id: int, message_id: int, body: GroupReactionIn,
                       authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    if body.emoji not in REACTION_EMOJIS:
        raise HTTPException(400, "Pick a reaction from the picker.")
    conn = _db()
    try:
        _group_reaction_message(conn, user["id"], group_id, message_id)
        conn.execute(
            "INSERT INTO group_reactions(group_message_id, user_id, emoji,"
            " created_at) VALUES (?,?,?,?)"
            " ON CONFLICT(group_message_id, user_id)"
            " DO UPDATE SET emoji = excluded.emoji,"
            " created_at = excluded.created_at",
            (message_id, user["id"], body.emoji, time.time()))
        conn.commit()
        reactions = _group_reactions_for(conn, [message_id], user["id"])
        return {"ok": True, "message_id": message_id,
                "reactions": reactions.get(message_id, [])}
    finally:
        conn.close()


@router.delete("/groups/{group_id}/messages/{message_id}/reactions")
def remove_group_reaction(group_id: int, message_id: int,
                          authorization: str | None = Header(
                              default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        _group_reaction_message(conn, user["id"], group_id, message_id)
        conn.execute(
            "DELETE FROM group_reactions WHERE group_message_id = ?"
            " AND user_id = ?", (message_id, user["id"]))
        conn.commit()
        reactions = _group_reactions_for(conn, [message_id], user["id"])
        return {"ok": True, "message_id": message_id,
                "reactions": reactions.get(message_id, [])}
    finally:
        conn.close()


# ------------------------------------------------------------ voice calls
# WebRTC audio-only, peer-to-peer, accepted friends only. This server is
# a signaling relay only: it authenticates both sides, checks friendship
# and blocks on every step, rate-limits call starts and signaling, and
# holds offer/answer/ICE in memory just long enough to connect the two
# browsers. Audio never passes through or is stored/recorded/monitored
# by Wersely (with owner-configured TURN, encrypted media may relay via
# that TURN server, which still cannot listen in). Ringing expires after
# CALL_RING_SECONDS (45s default). No call history is persisted.
class CallStartIn(BaseModel):
    sdp_offer: str = Field(min_length=10, max_length=30000)


class CallAnswerIn(BaseModel):
    sdp_answer: str = Field(min_length=10, max_length=30000)


class IceCandidateIn(BaseModel):
    candidate: str = Field(default="", max_length=1000)
    sdp_mid: str | None = Field(default=None, max_length=64)
    sdp_mline_index: int | None = Field(default=None, ge=0, le=16)
    username_fragment: str | None = Field(default=None, max_length=64)


def _clean_audio_sdp(sdp: str) -> str:
    """Audio-only enforcement: a real SDP with an audio section and no
    video section. Anything else is refused before it is relayed."""
    if "v=0" not in sdp or "m=audio" not in sdp or "m=video" in sdp:
        raise HTTPException(
            400, "Voice calls are audio-only — that call offer was refused.")
    return sdp


def _call_signal_guard(user_id: int) -> None:
    now = time.time()
    with _calls_lock:
        q = _call_signal_hits[user_id]
        while q and q[0] < now - 60:
            q.popleft()
        if len(q) >= CALL_SIGNAL_PER_MINUTE:
            raise HTTPException(429, "Too many call signals — please wait.")
        q.append(now)


def _call_start_guard(user_id: int) -> None:
    now = time.time()
    with _calls_lock:
        q = _call_starts[user_id]
        while q and q[0] < now - 600:
            q.popleft()
        if len(q) >= CALLS_PER_10_MINUTES:
            raise HTTPException(
                429, "Too many call attempts — please wait a few minutes "
                     "before calling again.")
        q.append(now)


def _ice_servers() -> tuple[list[dict], bool]:
    """STUN by default (public); TURN only if the owner configures it.
    Honest limit: STUN alone cannot connect some strict NAT/firewall
    networks — those calls need a TURN server (see README)."""
    stun = [u.strip() for u in os.getenv(
        "STUN_URLS",
        "stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302",
    ).split(",") if u.strip()]
    servers: list[dict] = [{"urls": stun}] if stun else []
    turn = [u.strip() for u in os.getenv("TURN_URLS", "").split(",")
            if u.strip()]
    if turn:
        entry: dict = {"urls": turn}
        username = os.getenv("TURN_USERNAME", "").strip()
        credential = os.getenv("TURN_CREDENTIAL", "").strip()
        if username:
            entry["username"] = username
        if credential:
            entry["credential"] = credential
        servers.append(entry)
    return servers, bool(turn)


@router.get("/calls/config")
def call_config(authorization: str | None = Header(default=None)):
    _current_user(authorization)
    servers, turn_configured = _ice_servers()
    return {
        "ok": True,
        "audio_only": True,
        "recording": False,
        "ring_timeout_seconds": CALL_RING_SECONDS,
        "ice_servers": servers,
        "turn_configured": turn_configured,
        "note": ("Calls are peer-to-peer and never recorded by Wersely. "
                 "Some strict networks need a TURN server; without one "
                 "configured, those calls may fail to connect."),
    }


@router.post("/calls/{other_id}")
def start_call(other_id: int, body: CallStartIn,
               authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    _call_signal_guard(user["id"])
    if other_id == user["id"]:
        raise HTTPException(400, "You cannot call yourself.")
    offer = _clean_audio_sdp(body.sdp_offer)
    conn = _db()
    try:
        # 404 unknown user, 403 blocked or not accepted friends.
        other = _require_friends(conn, user["id"], other_id)
    finally:
        conn.close()
    now = time.time()
    if user["muted_until"] > now:
        raise HTTPException(
            403, "Calling is paused while your chat is muted after "
                 "repeated blocked messages.")
    _call_start_guard(user["id"])
    with _calls_lock:
        _call_gc(now)
        for call in _calls.values():
            if call["status"] in ("ringing", "active") and (
                    user["id"] in (call["caller_id"], call["callee_id"])
                    or other_id in (call["caller_id"], call["callee_id"])):
                raise HTTPException(
                    409, "One of you is already in a call — please try "
                         "again in a moment.")
        call_id = secrets.token_urlsafe(18)
        _calls[call_id] = {
            "id": call_id,
            "caller_id": user["id"],
            "callee_id": other_id,
            "status": "ringing",
            "created_at": now,
            "expires_at": now + CALL_RING_SECONDS,
            "answered_at": None,
            "ended_at": None,
            "offer": offer,
            "answer": None,
            "ice": {},
        }
    return {"ok": True, "call_id": call_id, "status": "ringing",
            "with": _public_user(other, "friends"),
            "expires_at": now + CALL_RING_SECONDS,
            "ring_timeout_seconds": CALL_RING_SECONDS}


@router.get("/calls/incoming")
def incoming_calls(authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    _call_signal_guard(user["id"])
    now = time.time()
    with _calls_lock:
        _call_gc(now)
        ringing = [c for c in _calls.values()
                   if c["callee_id"] == user["id"]
                   and c["status"] == "ringing"]
    if not ringing:
        return {"ok": True, "calls": []}
    conn = _db()
    try:
        out = []
        for call in ringing:
            # Re-check at ring time: a block/unfriend since the call
            # started must stop it ringing.
            try:
                caller = _require_friends(conn, user["id"],
                                          call["caller_id"])
            except HTTPException:
                _end_calls_between(user["id"], call["caller_id"])
                continue
            out.append({
                "call_id": call["id"],
                "from": _public_user(caller, "friends"),
                "sdp_offer": call["offer"],
                "expires_at": call["expires_at"],
                "created_at": call["created_at"],
            })
        return {"ok": True, "calls": out}
    finally:
        conn.close()


def _call_for_participant(call_id: str, user_id: int) -> dict:
    with _calls_lock:
        _call_gc()
        call = _calls.get(call_id)
        if call is None or user_id not in (call["caller_id"],
                                           call["callee_id"]):
            # Same answer for unknown and not-yours: no probing.
            raise HTTPException(404, "Call not found.")
        return call


@router.get("/calls/{call_id}")
def call_status(call_id: str, ice_after: int = 0,
                authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    _call_signal_guard(user["id"])
    call = _call_for_participant(call_id, user["id"])
    peer_id = (call["callee_id"] if user["id"] == call["caller_id"]
               else call["caller_id"])
    with _calls_lock:
        _call_gc()
        peer_ice = [c for c in call["ice"].get(peer_id, [])
                    if c["seq"] > ice_after]
        return {
            "ok": True,
            "call_id": call_id,
            "status": call["status"],
            "i_am_caller": user["id"] == call["caller_id"],
            "peer_id": peer_id,
            "expires_at": call["expires_at"],
            "answered_at": call["answered_at"],
            # Only the caller receives the answer SDP.
            "sdp_answer": (call["answer"]
                           if user["id"] == call["caller_id"] else None),
            "peer_ice": peer_ice,
            "ice_next": peer_ice[-1]["seq"] if peer_ice else ice_after,
        }


@router.post("/calls/{call_id}/answer")
def answer_call(call_id: str, body: CallAnswerIn,
                authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    _call_signal_guard(user["id"])
    answer = _clean_audio_sdp(body.sdp_answer)
    call = _call_for_participant(call_id, user["id"])
    if user["id"] != call["callee_id"]:
        raise HTTPException(403, "Only the person being called can answer.")
    conn = _db()
    try:
        _require_friends(conn, user["id"], call["caller_id"])
    finally:
        conn.close()
    now = time.time()
    with _calls_lock:
        _call_gc(now)
        if call["status"] == "expired":
            raise HTTPException(410, "This call stopped ringing.")
        if call["status"] != "ringing":
            raise HTTPException(409, "This call is no longer ringing.")
        call["status"] = "active"
        call["answer"] = answer
        call["answered_at"] = now
        call["offer"] = None  # no longer needed once answered
    return {"ok": True, "call_id": call_id, "status": "active",
            "answered_at": now}


@router.post("/calls/{call_id}/decline")
def decline_call(call_id: str,
                 authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    _call_signal_guard(user["id"])
    call = _call_for_participant(call_id, user["id"])
    if user["id"] != call["callee_id"]:
        raise HTTPException(
            403, "Only the person being called can decline. "
                 "Use end to cancel your own call.")
    with _calls_lock:
        _call_gc()
        if call["status"] == "ringing":
            _end_call_record(call, "declined", time.time())
        status = call["status"]
    return {"ok": True, "call_id": call_id, "status": status}


@router.post("/calls/{call_id}/end")
def end_call(call_id: str,
             authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    _call_signal_guard(user["id"])
    call = _call_for_participant(call_id, user["id"])
    with _calls_lock:
        _call_gc()
        if call["status"] in ("ringing", "active"):
            _end_call_record(call, "ended", time.time())
        status = call["status"]
    return {"ok": True, "call_id": call_id, "status": status}


@router.post("/calls/{call_id}/ice")
def post_ice(call_id: str, body: IceCandidateIn,
             authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    _call_signal_guard(user["id"])
    call = _call_for_participant(call_id, user["id"])
    conn = _db()
    try:
        peer_id = (call["callee_id"] if user["id"] == call["caller_id"]
                   else call["caller_id"])
        _require_friends(conn, user["id"], peer_id)
    finally:
        conn.close()
    with _calls_lock:
        _call_gc()
        if call["status"] not in ("ringing", "active"):
            raise HTTPException(409, "This call has ended.")
        mine = call["ice"].setdefault(user["id"], [])
        if len(mine) >= 100:
            raise HTTPException(429, "Too many network candidates.")
        mine.append({
            "seq": len(mine) + 1,
            "candidate": body.candidate,
            "sdp_mid": body.sdp_mid,
            "sdp_mline_index": body.sdp_mline_index,
            "username_fragment": body.username_fragment,
        })
        return {"ok": True, "seq": len(mine)}


# ---------------------------------------------------------- gamification
# Daily streak + Wersely coins + badges + daily spin, stored server-side
# per Social account. Coins are fun-only: no cash value, never sold, and
# spending only unlocks cosmetic accents/frames/character tokens. The
# spin is server-authoritative (random prize chosen here, once per local
# day) so the client cannot forge prizes. Daily caps stop farming.
# Guests (no Social account) keep a local-only fallback in the browser;
# it is labelled as such and does not sync.
import datetime as _dt
import json as _json

BADGES = {
    "first_merge": {"emoji": "🎉", "name": "First Merge",
                    "hint": "Complete your first PDF merge"},
    "merge_master": {"emoji": "🧲", "name": "Merge Master",
                     "hint": "Complete 10 merges"},
    "night_owl": {"emoji": "🦉", "name": "Night Owl",
                  "hint": "Use a tool between midnight and 4 AM"},
    "early_bird": {"emoji": "🌅", "name": "Early Bird",
                   "hint": "Use a tool between 5 and 7 AM"},
    "streak_3": {"emoji": "🔥", "name": "3-Day Streak",
                 "hint": "Be active 3 days in a row"},
    "streak_7": {"emoji": "⚡", "name": "7-Day Streak",
                 "hint": "Be active 7 days in a row"},
    "social_star": {"emoji": "🌟", "name": "Social Star",
                    "hint": "Have 3 accepted friends"},
    "helper": {"emoji": "🤝", "name": "Helper",
               "hint": "Answer 3 anonymous questions"},
    "spinner": {"emoji": "🎡", "name": "Lucky Spinner",
                "hint": "Spin the daily wheel"},
    "coin_hoarder": {"emoji": "🪙", "name": "Coin Hoarder",
                     "hint": "Hold 500 coins at once"},
    "collector": {"emoji": "🎴", "name": "Collector",
                  "hint": "Unlock something with coins"},
}
SHOP_ITEMS = {
    "accent-sunset": {"name": "Sunset accent", "emoji": "🌇", "price": 100,
                      "kind": "theme_accent"},
    "accent-mint": {"name": "Mint accent", "emoji": "🌿", "price": 100,
                    "kind": "theme_accent"},
    "accent-violet": {"name": "Violet accent", "emoji": "🔮", "price": 150,
                      "kind": "theme_accent"},
    "frame-gold": {"name": "Golden DP frame", "emoji": "👑", "price": 200,
                   "kind": "dp_frame"},
    "character-token": {"name": "Character token", "emoji": "🎴",
                        "price": 250, "kind": "character"},
}
SPIN_PRIZES = [  # (weight, coins, item_or_None, label)
    (30, 10, None, "10 coins"), (25, 25, None, "25 coins"),
    (18, 50, None, "50 coins"), (12, 100, None, "100 coins"),
    (8, 200, None, "200 coins"), (4, 0, "accent-mint", "Mint accent"),
    (3, 0, "character-token", "Character token 🎴"),
]
ACTIVITY_COINS = {"merge": 10, "tool": 5, "login": 5}
ACTIVITY_DAILY_CAP = {"merge": 10, "tool": 20, "login": 1}


def _local_day(tz_offset_minutes: int | None) -> str:
    offset = max(-720, min(840, tz_offset_minutes or 0))
    return (_dt.datetime.now(_dt.timezone.utc)
            + _dt.timedelta(minutes=offset)).date().isoformat()


def _game_row(conn: sqlite3.Connection, user_id: int) -> sqlite3.Row:
    conn.execute(
        "INSERT OR IGNORE INTO gamification(user_id, updated_at)"
        " VALUES (?,?)", (user_id, time.time()))
    return conn.execute(
        "SELECT * FROM gamification WHERE user_id = ?",
        (user_id,)).fetchone()


def _award_badges(conn: sqlite3.Connection, user_id: int,
                  local_hour: int | None = None) -> list[str]:
    row = _game_row(conn, user_id)
    friends = conn.execute(
        "SELECT COUNT(*) c FROM friendships WHERE status = 'accepted'"
        " AND (user_low = ? OR user_high = ?)",
        (user_id, user_id)).fetchone()["c"]
    answers = conn.execute(
        "SELECT COUNT(*) c FROM anon_questions WHERE owner_id = ?"
        " AND status = 'answered'", (user_id,)).fetchone()["c"]
    unlocked = _json.loads(row["unlocked_items"] or "[]")
    earned = []
    tests = {
        "first_merge": row["total_merges"] >= 1,
        "merge_master": row["total_merges"] >= 10,
        "night_owl": local_hour is not None and 0 <= local_hour <= 4,
        "early_bird": local_hour is not None and 5 <= local_hour <= 7,
        "streak_3": row["streak_days"] >= 3,
        "streak_7": row["streak_days"] >= 7,
        "social_star": friends >= 3,
        "helper": answers >= 3,
        "spinner": row["spins"] >= 1,
        "coin_hoarder": row["coins"] >= 500,
        "collector": len(unlocked) >= 1,
    }
    for badge_id, ok in tests.items():
        if ok:
            cur = conn.execute(
                "INSERT OR IGNORE INTO user_badges(user_id, badge_id,"
                " earned_at) VALUES (?,?,?)",
                (user_id, badge_id, time.time()))
            if cur.rowcount:
                earned.append(badge_id)
    return earned


def _game_view(conn: sqlite3.Connection, user_id: int,
               tz_offset_minutes: int | None = None) -> dict:
    row = _game_row(conn, user_id)
    today = _local_day(tz_offset_minutes)
    badges = {r["badge_id"]: r["earned_at"] for r in conn.execute(
        "SELECT * FROM user_badges WHERE user_id = ?", (user_id,))}
    return {
        "coins": row["coins"], "streak_days": row["streak_days"],
        "last_active_date": row["last_active_date"],
        "total_merges": row["total_merges"],
        "total_tools": row["total_tools"], "spins": row["spins"],
        "spin_available": row["last_spin_date"] != today,
        "unlocked_items": _json.loads(row["unlocked_items"] or "[]"),
        "badges": [{"id": bid, **meta, "earned": bid in badges,
                    "earned_at": badges.get(bid)}
                   for bid, meta in BADGES.items()],
        "shop": [{"id": iid, **meta} for iid, meta in SHOP_ITEMS.items()],
        "note": ("Coins are fun-only with no cash value. Signed-in "
                 "progress is stored on the server; guests keep a "
                 "local-only fallback in their browser."),
    }


@router.get("/game/me")
def game_me(tz_offset_minutes: int = 0,
            authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        view = _game_view(conn, user["id"], tz_offset_minutes)
        conn.commit()
        return {"ok": True, "game": view}
    finally:
        conn.close()


class ActivityIn(BaseModel):
    kind: str  # merge | tool | login
    tz_offset_minutes: int = 0
    local_hour: int | None = None


@router.post("/game/activity")
def game_activity(body: ActivityIn,
                  authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    if body.kind not in ACTIVITY_COINS:
        raise HTTPException(400, "Unknown activity.")
    if body.local_hour is not None and not 0 <= body.local_hour <= 23:
        raise HTTPException(400, "Invalid local hour.")
    today = _local_day(body.tz_offset_minutes)
    conn = _db()
    try:
        row = _game_row(conn, user["id"])
        conn.execute(
            "INSERT OR IGNORE INTO game_events(user_id, kind, day, count)"
            " VALUES (?,?,?,0)", (user["id"], body.kind, today))
        ev = conn.execute(
            "SELECT count FROM game_events WHERE user_id = ? AND kind = ?"
            " AND day = ?", (user["id"], body.kind, today)).fetchone()
        coins_earned = 0
        if ev["count"] < ACTIVITY_DAILY_CAP[body.kind]:
            coins_earned = ACTIVITY_COINS[body.kind]
            if _premium_tier_of(user) is not None:
                coins_earned *= 2  # Premium/Ultra: 2x activity coins
            conn.execute(
                "UPDATE game_events SET count = count + 1 WHERE user_id = ?"
                " AND kind = ? AND day = ?",
                (user["id"], body.kind, today))
        # Streak: consecutive local days with any activity.
        streak = row["streak_days"]
        if row["last_active_date"] != today:
            yesterday = (_dt.date.fromisoformat(today)
                         - _dt.timedelta(days=1)).isoformat()
            streak = streak + 1 if row["last_active_date"] == yesterday else 1
            if streak > 1:
                coins_earned += min(25, streak * 2)  # streak bonus
        conn.execute(
            "UPDATE gamification SET coins = coins + ?, streak_days = ?,"
            " last_active_date = ?,"
            " total_merges = total_merges + ?,"
            " total_tools = total_tools + ?, updated_at = ?"
            " WHERE user_id = ?",
            (coins_earned, streak, today,
             1 if body.kind == "merge" else 0,
             1 if body.kind in ("merge", "tool") else 0,
             time.time(), user["id"]))
        if body.kind in ("merge", "tool"):
            for trow in conn.execute(
                    "SELECT team_id FROM team_members WHERE user_id = ?"
                    " AND status = 'active'", (user["id"],)):
                _team_event(conn, trow["team_id"], user["id"],
                            body.kind, "used a PDF tool"
                            if body.kind == "tool" else "merged PDFs")
        new_badges = _award_badges(conn, user["id"], body.local_hour)
        view = _game_view(conn, user["id"], body.tz_offset_minutes)
        conn.commit()
        return {"ok": True, "coins_earned": coins_earned,
                "new_badges": new_badges, "game": view}
    finally:
        conn.close()


class SpinIn(BaseModel):
    tz_offset_minutes: int = 0


@router.post("/game/spin")
def game_spin(body: SpinIn,
              authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    today = _local_day(body.tz_offset_minutes)
    conn = _db()
    try:
        row = _game_row(conn, user["id"])
        if row["last_spin_date"] == today:
            raise HTTPException(
                409, "You already spun today — come back tomorrow! 🎡")
        total = sum(w for w, *_ in SPIN_PRIZES)
        roll = secrets.randbelow(total)
        prize = SPIN_PRIZES[-1]
        for candidate in SPIN_PRIZES:
            if roll < candidate[0]:
                prize = candidate
                break
            roll -= candidate[0]
        _, coins, item, label = prize
        unlocked = _json.loads(row["unlocked_items"] or "[]")
        if item and item not in unlocked:
            unlocked.append(item)
        elif item:  # already owned: convert to coins, never a dud spin
            coins += 50
            label += " (already owned → +50 coins)"
        conn.execute(
            "UPDATE gamification SET coins = coins + ?, spins = spins + 1,"
            " last_spin_date = ?, unlocked_items = ?, updated_at = ?"
            " WHERE user_id = ?",
            (coins, today, _json.dumps(unlocked), time.time(), user["id"]))
        new_badges = _award_badges(conn, user["id"])
        view = _game_view(conn, user["id"], body.tz_offset_minutes)
        conn.commit()
        return {"ok": True, "prize": {"label": label, "coins": coins,
                                      "item": item},
                "new_badges": new_badges, "game": view}
    finally:
        conn.close()


class SpendIn(BaseModel):
    item_id: str


@router.post("/game/spend")
def game_spend(body: SpendIn,
               authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    item = SHOP_ITEMS.get(body.item_id)
    if item is None:
        raise HTTPException(404, "That item isn't in the coin shop.")
    conn = _db()
    try:
        row = _game_row(conn, user["id"])
        unlocked = _json.loads(row["unlocked_items"] or "[]")
        if body.item_id in unlocked:
            raise HTTPException(409, "You already own that.")
        if row["coins"] < item["price"]:
            raise HTTPException(
                400, f"Not enough coins — {item['name']} costs "
                     f"{item['price']}, you have {row['coins']}.")
        unlocked.append(body.item_id)
        conn.execute(
            "UPDATE gamification SET coins = coins - ?,"
            " unlocked_items = ?, updated_at = ? WHERE user_id = ?",
            (item["price"], _json.dumps(unlocked), time.time(),
             user["id"]))
        new_badges = _award_badges(conn, user["id"])
        view = _game_view(conn, user["id"])
        conn.commit()
        return {"ok": True, "unlocked": body.item_id,
                "new_badges": new_badges, "game": view}
    finally:
        conn.close()


# ------------------------------------------------------- message reactions
REACTION_EMOJIS = ["❤️", "😂", "😮", "😢", "👍", "🔥", "🎉", "🙏"]


def _reactions_for(conn: sqlite3.Connection, message_ids: list[int],
                   me_id: int) -> dict[int, list[dict]]:
    if not message_ids:
        return {}
    marks = ",".join("?" * len(message_ids))
    rows = conn.execute(
        f"""SELECT r.message_id, r.emoji, r.user_id, u.username,
                   u.dp_sticker
            FROM message_reactions r JOIN users u ON u.id = r.user_id
            WHERE r.message_id IN ({marks}) ORDER BY r.created_at""",
        message_ids).fetchall()
    out: dict[int, dict[str, dict]] = {}
    for r in rows:
        bucket = out.setdefault(r["message_id"], {})
        entry = bucket.setdefault(r["emoji"], {
            "emoji": r["emoji"], "count": 0, "users": [], "mine": False})
        entry["count"] += 1
        entry["users"].append({"id": r["user_id"],
                               "username": r["username"],
                               "dp_sticker": r["dp_sticker"]})
        if r["user_id"] == me_id:
            entry["mine"] = True
    return {mid: list(b.values()) for mid, b in out.items()}


class ReactionIn(BaseModel):
    emoji: str = Field(max_length=8)


def _reaction_message(conn, me_id: int, other_id: int, message_id: int):
    _require_friends(conn, me_id, other_id)
    row = conn.execute(
        """SELECT * FROM messages WHERE id = ?
           AND ((sender_id = ? AND recipient_id = ?)
             OR (sender_id = ? AND recipient_id = ?))""",
        (message_id, me_id, other_id, other_id, me_id)).fetchone()
    if row is None or row["created_at"] <= time.time() - MESSAGE_TTL_SECONDS:
        raise HTTPException(404, "Message not found (it may have "
                                 "disappeared after 24 hours).")
    return row


@router.post("/chat/{other_id}/messages/{message_id}/reactions")
def set_reaction(other_id: int, message_id: int, body: ReactionIn,
                 authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    if body.emoji not in REACTION_EMOJIS:
        raise HTTPException(400, "Pick a reaction from the picker.")
    conn = _db()
    try:
        _reaction_message(conn, user["id"], other_id, message_id)
        # One reaction per user per message: re-reacting changes it.
        conn.execute(
            "INSERT INTO message_reactions(message_id, user_id, emoji,"
            " created_at) VALUES (?,?,?,?)"
            " ON CONFLICT(message_id, user_id)"
            " DO UPDATE SET emoji = excluded.emoji,"
            " created_at = excluded.created_at",
            (message_id, user["id"], body.emoji, time.time()))
        conn.commit()
        reactions = _reactions_for(conn, [message_id], user["id"])
        return {"ok": True, "message_id": message_id,
                "reactions": reactions.get(message_id, [])}
    finally:
        conn.close()


@router.delete("/chat/{other_id}/messages/{message_id}/reactions")
def remove_reaction(other_id: int, message_id: int,
                    authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        _reaction_message(conn, user["id"], other_id, message_id)
        conn.execute(
            "DELETE FROM message_reactions WHERE message_id = ?"
            " AND user_id = ?", (message_id, user["id"]))
        conn.commit()
        reactions = _reactions_for(conn, [message_id], user["id"])
        return {"ok": True, "message_id": message_id,
                "reactions": reactions.get(message_id, [])}
    finally:
        conn.close()


# ------------------------------------------------- anonymous question box
# Opt-in per profile. The asker is anonymous TO THE OWNER (never shown),
# but their account id is stored server-side so abuse can be reported,
# blocked and reviewed — the UI and rules say this plainly. Questions
# pass the same moderation filter as chat before they are stored.
ANON_ASK_PER_OWNER_DAY = 5
ANON_ASK_PER_DAY = 20


def _question_view(row, owner_view: bool = False) -> dict:
    out = {
        "id": row["id"], "question": row["question"],
        "answer": row["answer"], "status": row["status"],
        "created_at": row["created_at"],
        "answered_at": row["answered_at"],
        "asker": "Anonymous",  # identity is never exposed
    }
    if owner_view:
        out["reported"] = bool(_col(row, "reported", 0))
    return out


class QuestionIn(BaseModel):
    question: str = Field(max_length=500)


@router.post("/questions/{owner_id}")
def ask_question(owner_id: int, body: QuestionIn,
                 authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    if owner_id == user["id"]:
        raise HTTPException(400, "You can't ask yourself anonymously.")
    text = body.question.strip()
    if len(text) < 3:
        raise HTTPException(400, "Please write a question first.")
    if _looks_like_attachment(text):
        raise HTTPException(400, ATTACHMENT_MESSAGE)
    conn = _db()
    try:
        owner = conn.execute("SELECT * FROM users WHERE id = ?",
                             (owner_id,)).fetchone()
        if owner is None:
            raise HTTPException(404, "User not found.")
        if not _col(owner, "anon_questions_open", 0):
            raise HTTPException(
                403, "This person hasn't opened their anonymous "
                     "question box.")
        if _is_blocked_either(conn, user["id"], owner_id):
            raise HTTPException(403, "Questions are unavailable here.")
        now = time.time()
        if user["muted_until"] > now:
            raise HTTPException(
                403, "Questions are paused on your account after "
                     "repeated blocked messages.")
        category = moderate(text)
        if category is not None:
            conn.execute(
                "INSERT INTO moderation_log(user_id, category, created_at)"
                " VALUES (?,?,?)", (user["id"], category, now))
            conn.commit()
            raise HTTPException(
                403, "That question was blocked and not sent — no "
                     "offensive content, phone numbers, emails, bank/OTP "
                     "or ID details, or illegal activity. Please keep it "
                     "kind.")
        day_ago = now - 86400
        per_owner = conn.execute(
            "SELECT COUNT(*) c FROM anon_questions WHERE asker_id = ?"
            " AND owner_id = ? AND created_at > ?",
            (user["id"], owner_id, day_ago)).fetchone()["c"]
        per_day = conn.execute(
            "SELECT COUNT(*) c FROM anon_questions WHERE asker_id = ?"
            " AND created_at > ?", (user["id"], day_ago)).fetchone()["c"]
        if per_owner >= ANON_ASK_PER_OWNER_DAY or per_day >= ANON_ASK_PER_DAY:
            raise HTTPException(
                429, "Question limit reached for today — please try "
                     "again tomorrow.")
        cur = conn.execute(
            "INSERT INTO anon_questions(owner_id, asker_id, question,"
            " status, created_at) VALUES (?,?,?,'pending',?)",
            (owner_id, user["id"], text, now))
        conn.commit()
        return {"ok": True, "question_id": cur.lastrowid,
                "message": "Sent anonymously. They'll see the question, "
                           "never your name."}
    finally:
        conn.close()


@router.get("/questions/me")
def my_questions(authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        rows = conn.execute(
            "SELECT * FROM anon_questions WHERE owner_id = ?"
            " AND status != 'deleted' ORDER BY created_at DESC LIMIT 100",
            (user["id"],)).fetchall()
        return {"ok": True,
                "anon_questions_open": bool(
                    _col(user, "anon_questions_open", 0)),
                "questions": [_question_view(r, owner_view=True)
                              for r in rows],
                "note": ("Askers are anonymous to you. Their account is "
                         "stored server-side only so abuse can be "
                         "reported/blocked and reviewed.")}
    finally:
        conn.close()


@router.get("/questions/user/{owner_id}")
def public_questions(owner_id: int,
                     authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        owner = conn.execute("SELECT * FROM users WHERE id = ?",
                             (owner_id,)).fetchone()
        if owner is None:
            raise HTTPException(404, "User not found.")
        rows = conn.execute(
            "SELECT * FROM anon_questions WHERE owner_id = ?"
            " AND status = 'answered' ORDER BY answered_at DESC LIMIT 50",
            (owner_id,)).fetchall()
        return {"ok": True, "owner": _public_user(owner),
                "anon_questions_open": bool(
                    _col(owner, "anon_questions_open", 0)),
                "questions": [_question_view(r) for r in rows]}
    finally:
        conn.close()


def _own_question(conn, qid: int, owner_id: int):
    row = conn.execute(
        "SELECT * FROM anon_questions WHERE id = ? AND owner_id = ?"
        " AND status != 'deleted'", (qid, owner_id)).fetchone()
    if row is None:
        raise HTTPException(404, "Question not found.")
    return row


class AnswerIn(BaseModel):
    answer: str = Field(max_length=1000)


@router.post("/questions/{qid}/answer")
def answer_question(qid: int, body: AnswerIn,
                    authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    text = body.answer.strip()
    if len(text) < 1:
        raise HTTPException(400, "Please write an answer first.")
    if _looks_like_attachment(text):
        raise HTTPException(400, ATTACHMENT_MESSAGE)
    conn = _db()
    try:
        _own_question(conn, qid, user["id"])
        if moderate(text) is not None:
            raise HTTPException(
                403, "That answer was blocked — no offensive content or "
                     "personal/financial/ID details in public answers.")
        now = time.time()
        conn.execute(
            "UPDATE anon_questions SET answer = ?, status = 'answered',"
            " answered_at = ? WHERE id = ?", (text, now, qid))
        new_badges = _award_badges(conn, user["id"])
        row = conn.execute("SELECT * FROM anon_questions WHERE id = ?",
                           (qid,)).fetchone()
        conn.commit()
        return {"ok": True, "question": _question_view(row, True),
                "new_badges": new_badges}
    finally:
        conn.close()


@router.delete("/questions/{qid}")
def delete_question(qid: int,
                    authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        _own_question(conn, qid, user["id"])
        conn.execute(
            "UPDATE anon_questions SET status = 'deleted',"
            " question = '', answer = NULL WHERE id = ?", (qid,))
        conn.commit()
        return {"ok": True, "message": "Question deleted."}
    finally:
        conn.close()


@router.post("/questions/{qid}/report")
def report_question(qid: int,
                    authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        row = _own_question(conn, qid, user["id"])
        conn.execute(
            "UPDATE anon_questions SET reported = 1 WHERE id = ?", (qid,))
        conn.execute(
            "INSERT INTO reports(reporter_id, reported_id, message_id,"
            " reason, created_at) VALUES (?,?,NULL,?,?)",
            (user["id"], row["asker_id"],
             "Anonymous question reported by profile owner.",
             time.time()))
        conn.commit()
        return {"ok": True,
                "message": "Thanks — reported for review. The asker "
                           "stays anonymous to you; you can also block "
                           "them from this question."}
    finally:
        conn.close()


@router.post("/questions/{qid}/block-asker")
def block_asker(qid: int,
                authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        row = _own_question(conn, qid, user["id"])
        conn.execute(
            "INSERT OR IGNORE INTO blocks(blocker_id, blocked_id,"
            " created_at) VALUES (?,?,?)",
            (user["id"], row["asker_id"], time.time()))
        low, high = _pair(user["id"], row["asker_id"])
        conn.execute(
            "DELETE FROM friendships WHERE user_low = ? AND user_high = ?",
            (low, high))
        conn.commit()
        _end_calls_between(user["id"], row["asker_id"])
        _end_listen_between(user["id"], row["asker_id"])
        return {"ok": True,
                "message": "Asker blocked. They can't ask, message or "
                           "call you again, and you still won't see who "
                           "they are."}
    finally:
        conn.close()


# -------------------------------------------------------- listen together
# Friends-only synced listening to built-in ORIGINAL generated tracks
# (WebAudio loops composed in the browser — no copyrighted music, no
# external links, nothing uploaded). The host controls play/pause/track;
# state syncs by polling server timestamps so both sides hear roughly
# the same position. Sessions are in-memory only, like call signaling.
LISTEN_TRACKS = [
    {"id": "lofi-rain", "title": "Lo-fi Rain", "mood": "chill",
     "emoji": "🌧️", "bpm": 72},
    {"id": "sunset-piano", "title": "Sunset Piano", "mood": "calm",
     "emoji": "🌇", "bpm": 64},
    {"id": "chai-groove", "title": "Chai Groove", "mood": "happy",
     "emoji": "☕", "bpm": 92},
    {"id": "midnight-drive", "title": "Midnight Drive", "mood": "focus",
     "emoji": "🌙", "bpm": 84},
    {"id": "monsoon-jazz", "title": "Monsoon Jazz", "mood": "jazzy",
     "emoji": "🎷", "bpm": 78},
    {"id": "morning-raga", "title": "Morning Raga", "mood": "fresh",
     "emoji": "🌅", "bpm": 68},
]
_LISTEN_TRACK_IDS = {t["id"] for t in LISTEN_TRACKS}
LISTEN_INVITE_SECONDS = 120
_listen: dict[str, dict] = {}
_listen_lock = threading.Lock()


def _listen_gc(now: float | None = None) -> None:
    now = time.time() if now is None else now
    for sid in list(_listen):
        s = _listen[sid]
        if s["status"] == "invited" and now >= s["expires_at"]:
            s["status"] = "expired"
            s["ended_at"] = now
        if s["status"] in ("ended", "expired", "declined") and \
                s.get("ended_at") and now - s["ended_at"] > 120:
            del _listen[sid]


def _end_listen_between(a: int, b: int) -> None:
    now = time.time()
    with _listen_lock:
        _listen_gc(now)
        for s in _listen.values():
            if {s["host_id"], s["guest_id"]} == {a, b} and \
                    s["status"] in ("invited", "active"):
                s["status"] = "ended"
                s["playing"] = False
                s["ended_at"] = now


def _purge_user_listen(user_id: int) -> None:
    with _listen_lock:
        for sid in [k for k, s in _listen.items()
                    if user_id in (s["host_id"], s["guest_id"])]:
            del _listen[sid]


def _listen_view(s: dict, me_id: int) -> dict:
    now = time.time()
    position = s["position"]
    if s["playing"] and s["status"] == "active":
        position += max(0.0, now - s["updated_at"])
    return {
        "id": s["id"], "status": s["status"],
        "host_id": s["host_id"], "guest_id": s["guest_id"],
        "i_am_host": s["host_id"] == me_id,
        "track_id": s["track_id"], "playing": s["playing"],
        "position": round(position, 2), "server_now": now,
        "updated_at": s["updated_at"],
        "tracks": LISTEN_TRACKS,
    }


def _listen_session(sid: str, user_id: int) -> dict:
    with _listen_lock:
        _listen_gc()
        s = _listen.get(sid)
        if s is None or user_id not in (s["host_id"], s["guest_id"]):
            raise HTTPException(404, "Listening session not found.")
        return s


@router.get("/listen/tracks")
def listen_tracks(authorization: str | None = Header(default=None)):
    _current_user(authorization)
    return {"ok": True, "tracks": LISTEN_TRACKS,
            "note": ("Original Wersely generated tracks only — no "
                     "copyrighted music and no external links.")}


class ListenStartIn(BaseModel):
    track_id: str = "lofi-rain"


@router.post("/listen/{other_id}")
def start_listen(other_id: int, body: ListenStartIn,
                 authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    if other_id == user["id"]:
        raise HTTPException(400, "Pick a friend to listen with.")
    if body.track_id not in _LISTEN_TRACK_IDS:
        raise HTTPException(400, "Pick a track from the Wersely list.")
    conn = _db()
    try:
        _require_friends(conn, user["id"], other_id)
    finally:
        conn.close()
    now = time.time()
    with _listen_lock:
        _listen_gc(now)
        for s in _listen.values():
            if s["status"] in ("invited", "active") and \
                    user["id"] in (s["host_id"], s["guest_id"]):
                raise HTTPException(
                    409, "You're already in a listening session.")
        sid = secrets.token_urlsafe(12)
        _listen[sid] = {
            "id": sid, "host_id": user["id"], "guest_id": other_id,
            "track_id": body.track_id, "playing": False, "position": 0.0,
            "status": "invited", "created_at": now, "updated_at": now,
            "expires_at": now + LISTEN_INVITE_SECONDS, "ended_at": None,
        }
        return {"ok": True, "session": _listen_view(_listen[sid],
                                                    user["id"])}


@router.get("/listen/incoming")
def incoming_listen(authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        with _listen_lock:
            _listen_gc()
            invites = [dict(s) for s in _listen.values()
                       if s["guest_id"] == user["id"]
                       and s["status"] == "invited"]
        out = []
        for s in invites:
            if _is_blocked_either(conn, user["id"], s["host_id"]):
                continue
            host = conn.execute("SELECT * FROM users WHERE id = ?",
                                (s["host_id"],)).fetchone()
            if host is None:
                continue
            view = _listen_view(s, user["id"])
            view["host"] = _public_user(host, "friends")
            out.append(view)
        return {"ok": True, "invites": out}
    finally:
        conn.close()


@router.get("/listen/{sid}")
def listen_status(sid: str,
                  authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    s = _listen_session(sid, user["id"])
    return {"ok": True, "session": _listen_view(s, user["id"])}


@router.post("/listen/{sid}/join")
def join_listen(sid: str,
                authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    s = _listen_session(sid, user["id"])
    if s["guest_id"] != user["id"]:
        raise HTTPException(403, "Only the invited friend can join.")
    if s["status"] == "expired":
        raise HTTPException(410, "That invite expired — ask them to "
                                 "start again.")
    if s["status"] != "invited":
        raise HTTPException(409, "That session is no longer open.")
    conn = _db()
    try:
        _require_friends(conn, user["id"], s["host_id"])
    finally:
        conn.close()
    now = time.time()
    with _listen_lock:
        s["status"] = "active"
        s["playing"] = True
        s["position"] = 0.0
        s["updated_at"] = now
    return {"ok": True, "session": _listen_view(s, user["id"])}


@router.post("/listen/{sid}/decline")
def decline_listen(sid: str,
                   authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    s = _listen_session(sid, user["id"])
    if s["guest_id"] != user["id"]:
        raise HTTPException(403, "Only the invited friend can decline.")
    with _listen_lock:
        if s["status"] == "invited":
            s["status"] = "declined"
            s["playing"] = False
            s["ended_at"] = time.time()
    return {"ok": True, "session": _listen_view(s, user["id"])}


@router.post("/listen/{sid}/leave")
def leave_listen(sid: str,
                 authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    s = _listen_session(sid, user["id"])
    with _listen_lock:
        if s["status"] in ("invited", "active"):
            s["status"] = "ended"
            s["playing"] = False
            s["ended_at"] = time.time()
    return {"ok": True, "session": _listen_view(s, user["id"])}


class ListenControlIn(BaseModel):
    action: str  # play | pause | track | seek
    track_id: str | None = None
    position: float | None = None


@router.post("/listen/{sid}/control")
def control_listen(sid: str, body: ListenControlIn,
                   authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    s = _listen_session(sid, user["id"])
    if s["host_id"] != user["id"]:
        raise HTTPException(
            403, "Only the host controls playback. You can leave anytime.")
    if s["status"] != "active":
        raise HTTPException(409, "Session isn't active yet.")
    now = time.time()
    with _listen_lock:
        # Freeze current position before applying the change.
        if s["playing"]:
            s["position"] += max(0.0, now - s["updated_at"])
        if body.action == "play":
            s["playing"] = True
        elif body.action == "pause":
            s["playing"] = False
        elif body.action == "track":
            if body.track_id not in _LISTEN_TRACK_IDS:
                raise HTTPException(400, "Pick a track from the list.")
            s["track_id"] = body.track_id
            s["position"] = 0.0
            s["playing"] = True
        elif body.action == "seek":
            s["position"] = max(0.0, min(3600.0, body.position or 0.0))
        else:
            raise HTTPException(400, "Unknown playback action.")
        s["updated_at"] = now
    return {"ok": True, "session": _listen_view(s, user["id"])}


# --------------------------------------------------------- daily puzzle
# Bank of 1000 original hard questions generated programmatically from
# templated math/logic/sequence/pattern generators (answers computed,
# never copied from any quiz source). One puzzle per day, deterministic
# by date; answer once per day, checked on the server, timed from first
# fetch. Correct answers earn coins and count toward the daily streak.
_PUZZLE_BANK: list[dict] | None = None


def _puzzle_bank() -> list[dict]:
    global _PUZZLE_BANK
    if _PUZZLE_BANK is not None:
        return _PUZZLE_BANK
    bank: list[dict] = []

    def add(category, question, answer, choices=None):
        bank.append({"id": len(bank), "category": category,
                     "question": question, "answer": str(answer),
                     "choices": choices})

    def mcq(category, question, answer, wrongs):
        opts = sorted({str(answer), *[str(w) for w in wrongs]},
                      key=lambda x: (len(x), x))
        add(category, question, answer, opts[:4] if str(answer) in opts[:4]
            else [str(answer)] + opts[:3])

    # 1) Two-step arithmetic (hard, no calculator vibes)
    for i in range(120):
        a, b, c = 37 + i * 3, 14 + (i % 29), 6 + (i % 17)
        ans = a * b - c * c + i
        mcq("Math", f"What is {a} × {b} − {c}² + {i}?", ans,
            [ans + 10, ans - 7, ans + b])
    # 2) Sequences: quadratic
    for i in range(100):
        a, d, e = 2 + i % 9, 3 + i % 7, 2 + i % 5
        seq = [a + d * n + e * n * n for n in range(5)]
        nxt = a + d * 5 + e * 25
        mcq("Sequence", "What comes next? " + ", ".join(map(str, seq))
            + ", ?", nxt, [nxt + e, nxt - d, nxt + 2 * e + d])
    # 3) Percentages / ratios
    for i in range(100):
        base = 200 + i * 40
        pct = 5 + (i % 12) * 5
        ans = base * pct // 100
        mcq("Math", f"{pct}% of {base} is what number?", ans,
            [ans + base // 20, ans - 10, ans * 2])
    # 4) Prime / divisibility logic
    def is_prime(n):
        return n > 1 and all(n % k for k in range(2, int(n ** .5) + 1))
    primes = [n for n in range(2, 700) if is_prime(n)]
    for i in range(80):
        idx = 5 + i
        mcq("Logic", f"What is the {idx + 1}th prime number?",
            primes[idx], [primes[idx + 1], primes[idx - 1],
                          primes[idx] + 2])
    # 5) Letter patterns (original)
    for i in range(80):
        start = i % 26
        step = 2 + (i // 26)
        letters = [chr(65 + (start + step * n) % 26) for n in range(5)]
        nxt = chr(65 + (start + step * 5) % 26)
        others = [chr(65 + (start + step * 5 + d) % 26) for d in (1, 2, 25)]
        mcq("Pattern", "What letter comes next? " + ", ".join(letters)
            + ", ?", nxt, others)
    # 6) Speed / work problems
    for i in range(80):
        dist = 60 + i * 15
        hours = 2 + i % 6
        ans = dist // hours if dist % hours == 0 else round(dist / hours, 1)
        mcq("Math", f"A train covers {dist} km in {hours} hours at a "
            "steady speed. What is its speed in km/h?", ans,
            [float(ans) + 5, float(ans) - 5, float(ans) + 12])
    # 7) Powers & roots
    for i in range(80):
        n = 6 + i
        mcq("Math", f"What is {n}² + {n + 1}²?", n * n + (n + 1) ** 2,
            [2 * n * n, (2 * n + 1) ** 2 // 2, n * n + n + 1])
    # 8) Logic: odd one out (multiples)
    for i in range(80):
        base = 3 + i % 9
        off = i // 9
        nums = [base * (k + 2 + off) for k in range(3)] + \
            [base * (7 + off) + 1]
        mcq("Logic", "Which number is NOT a multiple of "
            f"{base}? " + ", ".join(map(str, nums)), nums[-1], nums[:3])
    # 9) Calendar reasoning
    days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday",
            "Saturday", "Sunday"]
    for i in range(80):
        start = i % 7
        jump = 10 + i * 3
        ans = days[(start + jump) % 7]
        mcq("Logic", f"If today is {days[start]}, what day will it be "
            f"in {jump} days?", ans,
            [days[(start + jump + d) % 7] for d in (1, 2, 6)])
    # 10) Digit puzzles
    for i in range(100):
        n = 123 + i * 37
        digits = [int(ch) for ch in str(n)]
        ans = sum(digits) * len(digits)
        mcq("Pattern", f"Take the number {n}. Add its digits, then "
            "multiply by how many digits it has. What do you get?", ans,
            [ans + len(digits), sum(digits), ans - sum(digits)])
    # 11) Geometry
    for i in range(50):
        r = 3 + i
        mcq("Math", f"A circle has radius {r}. Using π ≈ 3.14, what is "
            "its area (approx)?", round(3.14 * r * r, 2),
            [round(2 * 3.14 * r, 2), round(3.14 * r * r, 2) + 10,
             r * r])
    # 12) Word logic: vowels
    words = ["banana", "computer", "elephant", "mountain", "river",
             "keyboard", "sunshine", "puzzle", "garden", "window",
             "library", "festival", "journey", "diamond", "harbour"]
    for i in range(50):
        w = (words[i % len(words)] + words[(i // len(words)) % len(words)]
             + words[(i * 3 + 1) % len(words)])
        ans = sum(1 for ch in w if ch in "aeiou")
        mcq("Pattern", f"How many vowels are in “{w}”? "
            "(a, e, i, o, u)", ans, [ans + 1, ans - 1, ans + 2])

    assert len(bank) == 1000, len(bank)
    _PUZZLE_BANK = bank
    return bank


def _puzzle_for_day(day: str) -> dict:
    ordinal = _dt.date.fromisoformat(day).toordinal()
    return _puzzle_bank()[(ordinal * 37 + 11) % 1000]


@router.get("/puzzle/today")
def puzzle_today(tz_offset_minutes: int = 0,
                 authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    day = _local_day(tz_offset_minutes)
    puzzle = _puzzle_for_day(day)
    conn = _db()
    try:
        row = conn.execute(
            "SELECT * FROM puzzle_attempts WHERE user_id = ? AND day = ?",
            (user["id"], day)).fetchone()
        now = time.time()
        if row is None:
            conn.execute(
                "INSERT INTO puzzle_attempts(user_id, day, puzzle_id,"
                " started_at) VALUES (?,?,?,?)",
                (user["id"], day, puzzle["id"], now))
            conn.commit()
            row = conn.execute(
                "SELECT * FROM puzzle_attempts WHERE user_id = ?"
                " AND day = ?", (user["id"], day)).fetchone()
        return {"ok": True, "day": day,
                "puzzle": {"id": puzzle["id"],
                           "category": puzzle["category"],
                           "question": puzzle["question"],
                           "choices": puzzle["choices"]},
                "attempted": row["answered_at"] is not None,
                "correct": bool(row["correct"])
                if row["answered_at"] else None,
                "points": row["points"],
                "elapsed_seconds": row["elapsed_seconds"],
                "bank_size": 1000,
                "note": ("One hard puzzle a day, same for everyone. "
                         "Timer starts when you open it; answer once.")}
    finally:
        conn.close()


class PuzzleAnswerIn(BaseModel):
    answer: str = Field(max_length=100)
    tz_offset_minutes: int = 0


@router.post("/puzzle/answer")
def puzzle_answer(body: PuzzleAnswerIn,
                  authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    day = _local_day(body.tz_offset_minutes)
    puzzle = _puzzle_for_day(day)
    conn = _db()
    try:
        row = conn.execute(
            "SELECT * FROM puzzle_attempts WHERE user_id = ? AND day = ?",
            (user["id"], day)).fetchone()
        if row is None:
            raise HTTPException(400, "Open today's puzzle first.")
        if row["answered_at"] is not None:
            raise HTTPException(
                409, "You already answered today's puzzle — new one "
                     "tomorrow!")
        now = time.time()
        elapsed = max(1, int(now - row["started_at"]))
        correct = body.answer.strip().lower() == puzzle["answer"].lower()
        points = 0
        coins = 0
        if correct:
            points = max(10, 100 - min(90, elapsed // 2))
            coins = 20 + (10 if elapsed <= 60 else 0)
        conn.execute(
            "UPDATE puzzle_attempts SET correct = ?, elapsed_seconds = ?,"
            " points = ?, answered_at = ? WHERE user_id = ? AND day = ?",
            (int(correct), elapsed, points, now, user["id"], day))
        # Streak integration: answering counts as today's activity.
        grow = _game_row(conn, user["id"])
        streak = grow["streak_days"]
        if grow["last_active_date"] != day:
            yesterday = (_dt.date.fromisoformat(day)
                         - _dt.timedelta(days=1)).isoformat()
            streak = streak + 1 if grow["last_active_date"] == yesterday \
                else 1
        conn.execute(
            "UPDATE gamification SET coins = coins + ?, streak_days = ?,"
            " last_active_date = ?, updated_at = ? WHERE user_id = ?",
            (coins, streak, day, now, user["id"]))
        new_badges = _award_badges(conn, user["id"])
        view = _game_view(conn, user["id"], body.tz_offset_minutes)
        conn.commit()
        return {"ok": True, "correct": correct,
                "correct_answer": puzzle["answer"], "points": points,
                "coins_earned": coins, "elapsed_seconds": elapsed,
                "new_badges": new_badges, "game": view}
    finally:
        conn.close()


@router.get("/puzzle/leaderboard")
def puzzle_leaderboard(tz_offset_minutes: int = 0,
                       authorization: str | None = Header(default=None)):
    _current_user(authorization)
    day = _local_day(tz_offset_minutes)
    conn = _db()
    try:
        daily = conn.execute(
            """SELECT u.username, u.dp_sticker, p.points,
                      p.elapsed_seconds, p.correct
               FROM puzzle_attempts p JOIN users u ON u.id = p.user_id
               WHERE p.day = ? AND p.answered_at IS NOT NULL
               ORDER BY p.correct DESC, p.points DESC,
                        p.elapsed_seconds ASC LIMIT 20""",
            (day,)).fetchall()
        all_time = conn.execute(
            """SELECT u.username, u.dp_sticker,
                      SUM(p.points) AS points, COUNT(*) AS played,
                      SUM(p.correct) AS solved
               FROM puzzle_attempts p JOIN users u ON u.id = p.user_id
               WHERE p.answered_at IS NOT NULL
               GROUP BY p.user_id ORDER BY points DESC LIMIT 20""",
        ).fetchall()
        return {"ok": True, "day": day,
                "daily": [dict(r) for r in daily],
                "all_time": [dict(r) for r in all_time]}
    finally:
        conn.close()


# ------------------------------------------------------ daily compliments
# Anonymous compliment to a friend: original bank or custom filtered
# text, one per friend per day. Receiver sees the compliment, never the
# sender; sender id is stored server-side for abuse handling only.
COMPLIMENT_BANK = [
    "You make ordinary days feel lighter. 🌤️",
    "Your kindness is quieter than you think — and stronger.",
    "Talking to you is the best part of some days.",
    "You have a rare gift: people feel heard around you.",
    "Your smile should be illegal levels of contagious. 😊",
    "You work harder than anyone notices. It shows.",
    "The world is genuinely better with you in it.",
    "You turn small moments into good memories.",
    "Your courage inspires people you don't even know.",
    "You are someone's reason to keep going. Remember that.",
    "Your laugh could fix a bad Monday.",
    "You think deeply and care honestly. Rare combo.",
    "Every team needs a person like you.",
    "You make people feel like they belong.",
    "Your patience is a superpower.",
    "You are growing into someone amazing — keep going.",
    "Your ideas always add colour to the room. 🎨",
    "You deserve the same kindness you give everyone.",
    "Being your friend is an upgrade to life.",
    "You handle hard days with so much grace.",
    "Your energy is sunshine with better timing. ☀️",
    "You notice things others miss — that's wisdom.",
    "Someone out there is grateful you exist. It's me.",
    "You make hard work look graceful.",
    "Your honesty is refreshing in this world.",
    "You are proof that good people still exist.",
    "Keep shining — it's working. ✨",
    "Your presence calms people down.",
    "You have main-character energy, in the best way.",
    "Thank you for being exactly you.",
]


@router.get("/compliments/bank")
def compliment_bank(authorization: str | None = Header(default=None)):
    _current_user(authorization)
    return {"ok": True, "compliments": COMPLIMENT_BANK}


@router.post("/compliments/seen")
def compliments_seen(authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        conn.execute(
            "UPDATE compliments SET seen_at = ? WHERE receiver_id = ?"
            " AND seen_at IS NULL", (time.time(), user["id"]))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()



class ComplimentIn(BaseModel):
    bank_index: int | None = None
    custom: str | None = Field(default=None, max_length=200)
    tz_offset_minutes: int = 0


@router.post("/compliments/{friend_id}")
def send_compliment(friend_id: int, body: ComplimentIn,
                    authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    if friend_id == user["id"]:
        raise HTTPException(400, "Pick a friend to compliment.")
    if (body.bank_index is None) == (not (body.custom or "").strip()):
        raise HTTPException(
            400, "Pick a compliment from the list or write your own.")
    if body.bank_index is not None:
        if not 0 <= body.bank_index < len(COMPLIMENT_BANK):
            raise HTTPException(400, "Pick a compliment from the list.")
        text = COMPLIMENT_BANK[body.bank_index]
    else:
        text = body.custom.strip()
        if _looks_like_attachment(text) or moderate(text) is not None:
            raise HTTPException(
                403, "That compliment was blocked — keep it kind, with "
                     "no phone numbers, emails, bank/OTP/ID details or "
                     "offensive content.")
    day = _local_day(body.tz_offset_minutes)
    conn = _db()
    try:
        _require_friends(conn, user["id"], friend_id)
        try:
            conn.execute(
                "INSERT INTO compliments(sender_id, receiver_id, text,"
                " day, created_at) VALUES (?,?,?,?,?)",
                (user["id"], friend_id, text, day, time.time()))
        except sqlite3.IntegrityError:
            raise HTTPException(
                409, "You already sent them a compliment today — "
                     "another tomorrow! 💌")
        conn.commit()
        return {"ok": True,
                "message": "Compliment sent anonymously 💌 They'll see "
                           "the words, never your name."}
    finally:
        conn.close()


@router.get("/compliments/incoming")
def incoming_compliments(authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        rows = conn.execute(
            "SELECT id, text, created_at FROM compliments"
            " WHERE receiver_id = ? AND seen_at IS NULL"
            " ORDER BY created_at DESC LIMIT 20",
            (user["id"],)).fetchall()
        recent = conn.execute(
            "SELECT id, text, created_at FROM compliments"
            " WHERE receiver_id = ? ORDER BY created_at DESC LIMIT 20",
            (user["id"],)).fetchall()
        return {"ok": True,
                "unseen": [dict(r) for r in rows],
                "recent": [dict(r) for r in recent],
                "note": ("Compliments are anonymous to you; the sender "
                         "is stored server-side only for abuse "
                         "handling.")}
    finally:
        conn.close()


# -------------------------------------------------------- team workspace
# Create a team, invite by username, roles owner/admin/member, member
# list, team activity (member tool/merge totals), announcements board.
# NO shared document storage: PDFs are never stored or shared in teams —
# the UI and rules state this plainly.
TEAM_MAX_MEMBERS = 50


def _team_role(conn, team_id: int, user_id: int) -> str | None:
    row = conn.execute(
        "SELECT role FROM team_members WHERE team_id = ? AND user_id = ?"
        " AND status = 'active'", (team_id, user_id)).fetchone()
    return row["role"] if row else None


def _team_or_404(conn, team_id: int):
    team = conn.execute("SELECT * FROM teams WHERE id = ?",
                        (team_id,)).fetchone()
    if team is None:
        raise HTTPException(404, "Team not found.")
    return team


def _require_team_member(conn, team_id: int, user_id: int) -> str:
    _team_or_404(conn, team_id)
    role = _team_role(conn, team_id, user_id)
    if role is None:
        raise HTTPException(403, "You're not a member of this team.")
    return role


def _team_view(conn, team, me_id: int) -> dict:
    members = conn.execute(
        """SELECT u.id, u.username, u.dp_sticker, m.role, m.status,
                  COALESCE(g.total_merges, 0) AS merges,
                  COALESCE(g.total_tools, 0) AS tools,
                  COALESCE(g.streak_days, 0) AS streak_days
           FROM team_members m JOIN users u ON u.id = m.user_id
           LEFT JOIN gamification g ON g.user_id = u.id
           WHERE m.team_id = ? ORDER BY
             CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1
             ELSE 2 END, u.username""",
        (team["id"],)).fetchall()
    active = [dict(m) for m in members if m["status"] == "active"]
    invited = [dict(m) for m in members if m["status"] == "invited"]
    announcements = conn.execute(
        """SELECT a.id, a.text, a.created_at, u.username AS author
           FROM team_announcements a JOIN users u ON u.id = a.author_id
           WHERE a.team_id = ? ORDER BY a.created_at DESC LIMIT 30""",
        (team["id"],)).fetchall()
    events = conn.execute(
        """SELECT e.kind, e.detail, e.created_at, u.username AS actor
           FROM team_events e JOIN users u ON u.id = e.actor_id
           WHERE e.team_id = ? ORDER BY e.created_at DESC LIMIT 30""",
        (team["id"],)).fetchall()
    return {
        "id": team["id"], "name": team["name"],
        "owner_id": team["owner_id"], "created_at": team["created_at"],
        "my_role": _team_role(conn, team["id"], me_id),
        "members": active, "invited": invited,
        "activity": {
            "total_merges": sum(m["merges"] for m in active),
            "total_tools": sum(m["tools"] for m in active),
            "member_count": len(active),
        },
        "announcements": [dict(a) for a in announcements],
        "events": [dict(e) for e in events],
        "note": ("Teams share announcements and activity counts only. "
                 "Documents are never stored or shared in a team."),
    }


def _team_event(conn, team_id: int, actor_id: int, kind: str,
                detail: str = ""):
    conn.execute(
        "INSERT INTO team_events(team_id, actor_id, kind, detail,"
        " created_at) VALUES (?,?,?,?,?)",
        (team_id, actor_id, kind, detail[:200], time.time()))


class TeamIn(BaseModel):
    name: str = Field(max_length=60)


@router.post("/teams")
def create_team(body: TeamIn,
                authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    name = body.name.strip()
    if len(name) < 2:
        raise HTTPException(400, "Give your team a name.")
    if moderate(name) is not None:
        raise HTTPException(400, "That team name isn't allowed.")
    conn = _db()
    try:
        owned = conn.execute(
            "SELECT COUNT(*) c FROM teams WHERE owner_id = ?",
            (user["id"],)).fetchone()["c"]
        max_teams = 10 if _premium_tier_of(user) else 5
        if owned >= max_teams:
            raise HTTPException(409, f"You can own up to {max_teams} teams.")
        now = time.time()
        cur = conn.execute(
            "INSERT INTO teams(name, owner_id, created_at) VALUES (?,?,?)",
            (name, user["id"], now))
        team_id = cur.lastrowid
        conn.execute(
            "INSERT INTO team_members(team_id, user_id, role, status,"
            " joined_at) VALUES (?,?,'owner','active',?)",
            (team_id, user["id"], now))
        _team_event(conn, team_id, user["id"], "created", name)
        conn.commit()
        team = _team_or_404(conn, team_id)
        return {"ok": True, "team": _team_view(conn, team, user["id"])}
    finally:
        conn.close()


@router.get("/teams/mine")
def my_teams(authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        rows = conn.execute(
            """SELECT t.*, m.role, m.status AS my_status FROM teams t
               JOIN team_members m ON m.team_id = t.id
               WHERE m.user_id = ? ORDER BY t.created_at DESC""",
            (user["id"],)).fetchall()
        teams, invites = [], []
        for r in rows:
            entry = {"id": r["id"], "name": r["name"],
                     "owner_id": r["owner_id"], "my_role": r["role"]}
            (teams if r["my_status"] == "active" else invites).append(entry)
        return {"ok": True, "teams": teams, "invites": invites}
    finally:
        conn.close()


@router.get("/teams/{team_id}")
def team_detail(team_id: int,
                authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        _require_team_member(conn, team_id, user["id"])
        return {"ok": True,
                "team": _team_view(conn, _team_or_404(conn, team_id),
                                   user["id"])}
    finally:
        conn.close()


class TeamInviteIn(BaseModel):
    username: str


@router.post("/teams/{team_id}/invite")
def invite_team(team_id: int, body: TeamInviteIn,
                authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        role = _require_team_member(conn, team_id, user["id"])
        if role not in ("owner", "admin"):
            raise HTTPException(
                403, "Only the owner or an admin can invite members.")
        target = conn.execute(
            "SELECT * FROM users WHERE username = ? COLLATE NOCASE",
            (body.username.strip(),)).fetchone()
        if target is None:
            raise HTTPException(404, "No Wersely user with that username.")
        if _is_blocked_either(conn, user["id"], target["id"]):
            raise HTTPException(403, "You can't invite this user.")
        count = conn.execute(
            "SELECT COUNT(*) c FROM team_members WHERE team_id = ?",
            (team_id,)).fetchone()["c"]
        if count >= TEAM_MAX_MEMBERS:
            raise HTTPException(409, "This team is full.")
        existing = conn.execute(
            "SELECT status FROM team_members WHERE team_id = ?"
            " AND user_id = ?", (team_id, target["id"])).fetchone()
        if existing:
            raise HTTPException(
                409, "They're already a member or already invited.")
        conn.execute(
            "INSERT INTO team_members(team_id, user_id, role, status)"
            " VALUES (?,?,'member','invited')", (team_id, target["id"]))
        _team_event(conn, team_id, user["id"], "invited",
                    target["username"])
        conn.commit()
        return {"ok": True,
                "message": f"Invite sent to {target['username']}."}
    finally:
        conn.close()


@router.post("/teams/{team_id}/accept")
def accept_team(team_id: int,
                authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        _team_or_404(conn, team_id)
        cur = conn.execute(
            "UPDATE team_members SET status = 'active', joined_at = ?"
            " WHERE team_id = ? AND user_id = ? AND status = 'invited'",
            (time.time(), team_id, user["id"]))
        if not cur.rowcount:
            raise HTTPException(404, "No invite found for you here.")
        _team_event(conn, team_id, user["id"], "joined")
        conn.commit()
        return {"ok": True,
                "team": _team_view(conn, _team_or_404(conn, team_id),
                                   user["id"])}
    finally:
        conn.close()


@router.post("/teams/{team_id}/decline")
def decline_team(team_id: int,
                 authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        cur = conn.execute(
            "DELETE FROM team_members WHERE team_id = ? AND user_id = ?"
            " AND status = 'invited'", (team_id, user["id"]))
        if not cur.rowcount:
            raise HTTPException(404, "No invite found for you here.")
        conn.commit()
        return {"ok": True, "message": "Invite declined."}
    finally:
        conn.close()


class AnnouncementIn(BaseModel):
    text: str = Field(max_length=500)


@router.post("/teams/{team_id}/announcements")
def post_announcement(team_id: int, body: AnnouncementIn,
                      authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    text = body.text.strip()
    if len(text) < 2:
        raise HTTPException(400, "Write an announcement first.")
    if _looks_like_attachment(text) or moderate(text) is not None:
        raise HTTPException(
            403, "That announcement was blocked — no offensive "
                 "content, phone numbers, emails, bank/OTP/ID details "
                 "or attachments/links.")
    conn = _db()
    try:
        _require_team_member(conn, team_id, user["id"])
        conn.execute(
            "INSERT INTO team_announcements(team_id, author_id, text,"
            " created_at) VALUES (?,?,?,?)",
            (team_id, user["id"], text, time.time()))
        _team_event(conn, team_id, user["id"], "announcement",
                    text[:80])
        conn.commit()
        return {"ok": True,
                "team": _team_view(conn, _team_or_404(conn, team_id),
                                   user["id"])}
    finally:
        conn.close()


class TeamRoleIn(BaseModel):
    user_id: int
    role: str  # admin | member


@router.post("/teams/{team_id}/role")
def set_team_role(team_id: int, body: TeamRoleIn,
                  authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    if body.role not in ("admin", "member"):
        raise HTTPException(400, "Role must be admin or member.")
    conn = _db()
    try:
        team = _team_or_404(conn, team_id)
        if team["owner_id"] != user["id"]:
            raise HTTPException(403, "Only the team owner sets roles.")
        if body.user_id == team["owner_id"]:
            raise HTTPException(400, "The owner's role can't change.")
        cur = conn.execute(
            "UPDATE team_members SET role = ? WHERE team_id = ?"
            " AND user_id = ? AND status = 'active'",
            (body.role, team_id, body.user_id))
        if not cur.rowcount:
            raise HTTPException(404, "Member not found.")
        conn.commit()
        return {"ok": True,
                "team": _team_view(conn, team, user["id"])}
    finally:
        conn.close()


@router.post("/teams/{team_id}/remove/{member_id}")
def remove_team_member(team_id: int, member_id: int,
                       authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        team = _team_or_404(conn, team_id)
        role = _require_team_member(conn, team_id, user["id"])
        if member_id == team["owner_id"]:
            raise HTTPException(400, "The owner can't be removed.")
        target_role = _team_role(conn, team_id, member_id)
        if target_role is None:
            raise HTTPException(404, "Member not found.")
        if role == "member" or (role == "admin"
                                and target_role == "admin"
                                and team["owner_id"] != user["id"]):
            raise HTTPException(
                403, "Only the owner (or an admin, for members) can "
                     "remove people.")
        conn.execute(
            "DELETE FROM team_members WHERE team_id = ? AND user_id = ?",
            (team_id, member_id))
        _team_event(conn, team_id, user["id"], "removed", str(member_id))
        conn.commit()
        return {"ok": True, "team": _team_view(conn, team, user["id"])}
    finally:
        conn.close()


@router.post("/teams/{team_id}/leave")
def leave_team(team_id: int,
               authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        team = _team_or_404(conn, team_id)
        if team["owner_id"] == user["id"]:
            raise HTTPException(
                400, "Owners can't leave — delete the team instead, "
                     "or remove members first.")
        cur = conn.execute(
            "DELETE FROM team_members WHERE team_id = ? AND user_id = ?"
            " AND status = 'active'", (team_id, user["id"]))
        if not cur.rowcount:
            raise HTTPException(404, "You're not in this team.")
        _team_event(conn, team_id, user["id"], "left")
        conn.commit()
        return {"ok": True, "message": "You left the team."}
    finally:
        conn.close()


@router.delete("/teams/{team_id}")
def delete_team(team_id: int,
                authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        team = _team_or_404(conn, team_id)
        if team["owner_id"] != user["id"]:
            raise HTTPException(403, "Only the owner can delete a team.")
        with conn:
            conn.execute("DELETE FROM team_events WHERE team_id = ?",
                         (team_id,))
            conn.execute(
                "DELETE FROM team_announcements WHERE team_id = ?",
                (team_id,))
            conn.execute("DELETE FROM team_members WHERE team_id = ?",
                         (team_id,))
            conn.execute("DELETE FROM teams WHERE id = ?", (team_id,))
        return {"ok": True, "message": "Team deleted."}
    finally:
        conn.close()


# ------------------------------------------------------- confessions wall
# Signed-in users post anonymously: identity is hidden publicly but the
# author id is stored server-side for abuse handling (stated plainly in
# UI/rules). Posts auto-delete after 24 hours, pass the same moderation
# filter as chat, can be reacted to and reported; 3 distinct reports
# hide a post pending owner review via the reports queue.
CONFESSION_DAILY_LIMIT = 5
CONFESSION_HIDE_REPORTS = 3


def _confession_view(conn, row, me_id: int) -> dict:
    reactions = {}
    for r in conn.execute(
            "SELECT emoji, user_id FROM confession_reactions"
            " WHERE confession_id = ?", (row["id"],)):
        entry = reactions.setdefault(
            r["emoji"], {"emoji": r["emoji"], "count": 0, "mine": False})
        entry["count"] += 1
        if r["user_id"] == me_id:
            entry["mine"] = True
    return {
        "id": row["id"], "text": row["text"],
        "created_at": row["created_at"],
        "expires_at": row["created_at"] + MESSAGE_TTL_SECONDS,
        "author": "Anonymous", "mine": row["author_id"] == me_id,
        "reactions": list(reactions.values()),
    }


class ConfessionIn(BaseModel):
    text: str = Field(max_length=500)


@router.post("/confessions")
def post_confession(body: ConfessionIn,
                    authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    text = body.text.strip()
    if len(text) < 3:
        raise HTTPException(400, "Write your confession first.")
    if _looks_like_attachment(text):
        raise HTTPException(400, ATTACHMENT_MESSAGE)
    conn = _db()
    try:
        now = time.time()
        if user["muted_until"] > now:
            raise HTTPException(
                403, "Posting is paused on your account after repeated "
                     "blocked messages.")
        category = moderate(text)
        if category is not None:
            conn.execute(
                "INSERT INTO moderation_log(user_id, category, created_at)"
                " VALUES (?,?,?)", (user["id"], category, now))
            if category == "child_safety":
                conn.execute(
                    "INSERT INTO reports(reporter_id, reported_id,"
                    " message_id, reason, created_at)"
                    " VALUES (?,?,NULL,?,?)",
                    (user["id"], user["id"],
                     "AUTO-FLAG: child-safety filter blocked a "
                     "confession.", now))
            conn.commit()
            raise HTTPException(
                403, "That confession was blocked and not posted — no "
                     "offensive content, phone numbers, emails, "
                     "bank/OTP/ID details or illegal activity.")
        today_count = conn.execute(
            "SELECT COUNT(*) c FROM confessions WHERE author_id = ?"
            " AND created_at > ?", (user["id"], now - 86400),
        ).fetchone()["c"]
        if today_count >= CONFESSION_DAILY_LIMIT:
            raise HTTPException(
                429, "Confession limit reached for today "
                     f"({CONFESSION_DAILY_LIMIT}/day).")
        cur = conn.execute(
            "INSERT INTO confessions(author_id, text, created_at)"
            " VALUES (?,?,?)", (user["id"], text, now))
        conn.commit()
        row = conn.execute("SELECT * FROM confessions WHERE id = ?",
                           (cur.lastrowid,)).fetchone()
        return {"ok": True, "confession": _confession_view(conn, row,
                                                           user["id"]),
                "message": "Posted anonymously. It disappears after "
                           "24 hours."}
    finally:
        conn.close()


@router.get("/confessions")
def list_confessions(authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        cutoff = time.time() - MESSAGE_TTL_SECONDS
        rows = conn.execute(
            "SELECT * FROM confessions WHERE created_at > ?"
            " AND status = 'live' ORDER BY created_at DESC LIMIT 50",
            (cutoff,)).fetchall()
        return {"ok": True,
                "confessions": [_confession_view(conn, r, user["id"])
                                for r in rows],
                "note": ("Anonymous to everyone here; author accounts "
                         "are stored server-side only for abuse "
                         "handling. Posts disappear after 24 hours.")}
    finally:
        conn.close()


def _confession_or_404(conn, cid: int):
    row = conn.execute(
        "SELECT * FROM confessions WHERE id = ? AND status = 'live'"
        " AND created_at > ?",
        (cid, time.time() - MESSAGE_TTL_SECONDS)).fetchone()
    if row is None:
        raise HTTPException(404, "Confession not found (it may have "
                                 "disappeared after 24 hours).")
    return row


@router.post("/confessions/{cid}/reactions")
def react_confession(cid: int, body: ReactionIn,
                     authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    if body.emoji not in REACTION_EMOJIS:
        raise HTTPException(400, "Pick a reaction from the picker.")
    conn = _db()
    try:
        row = _confession_or_404(conn, cid)
        conn.execute(
            "INSERT INTO confession_reactions(confession_id, user_id,"
            " emoji, created_at) VALUES (?,?,?,?)"
            " ON CONFLICT(confession_id, user_id)"
            " DO UPDATE SET emoji = excluded.emoji",
            (cid, user["id"], body.emoji, time.time()))
        conn.commit()
        return {"ok": True,
                "confession": _confession_view(conn, row, user["id"])}
    finally:
        conn.close()


@router.delete("/confessions/{cid}/reactions")
def unreact_confession(cid: int,
                       authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        row = _confession_or_404(conn, cid)
        conn.execute(
            "DELETE FROM confession_reactions WHERE confession_id = ?"
            " AND user_id = ?", (cid, user["id"]))
        conn.commit()
        return {"ok": True,
                "confession": _confession_view(conn, row, user["id"])}
    finally:
        conn.close()


@router.post("/confessions/{cid}/report")
def report_confession(cid: int,
                      authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        row = _confession_or_404(conn, cid)
        if row["author_id"] == user["id"]:
            raise HTTPException(400, "That's your own confession — "
                                     "you can delete it instead.")
        cur = conn.execute(
            "INSERT OR IGNORE INTO confession_reports(confession_id,"
            " reporter_id, created_at) VALUES (?,?,?)",
            (cid, user["id"], time.time()))
        if cur.rowcount:
            conn.execute(
                "INSERT INTO reports(reporter_id, reported_id,"
                " message_id, reason, created_at) VALUES (?,?,NULL,?,?)",
                (user["id"], row["author_id"],
                 "Anonymous confession reported.", time.time()))
        count = conn.execute(
            "SELECT COUNT(*) c FROM confession_reports"
            " WHERE confession_id = ?", (cid,)).fetchone()["c"]
        hidden = count >= CONFESSION_HIDE_REPORTS
        if hidden:
            conn.execute(
                "UPDATE confessions SET status = 'hidden' WHERE id = ?",
                (cid,))
        conn.commit()
        return {"ok": True, "hidden": hidden,
                "message": "Thanks — reported for review."}
    finally:
        conn.close()


@router.delete("/confessions/{cid}")
def delete_confession(cid: int,
                      authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        row = conn.execute(
            "SELECT * FROM confessions WHERE id = ? AND author_id = ?",
            (cid, user["id"])).fetchone()
        if row is None:
            raise HTTPException(404, "Confession not found.")
        conn.execute(
            "DELETE FROM confession_reactions WHERE confession_id = ?",
            (cid,))
        conn.execute(
            "DELETE FROM confession_reports WHERE confession_id = ?",
            (cid,))
        conn.execute("DELETE FROM confessions WHERE id = ?", (cid,))
        conn.commit()
        return {"ok": True, "message": "Confession deleted."}
    finally:
        conn.close()



# ------------------------------------------------------------- reviews
# Real user reviews only: signed-in users leave ONE 1-5 star review
# (editable, deletable), the public list/average is computed from live
# reviews in the database, and nothing is seeded or faked — with no
# reviews the API honestly returns count 0 / average null and the
# homepage shows an empty state. Text passes the same moderation
# filter as chat (no offensive content, phone/email/bank/OTP/ID
# details, illegal activity, links or handles). Helpful votes are one
# per user (toggle); 3 distinct reports hide a review pending owner
# review via the reports queue (same pattern as confessions).
REVIEW_SUBMISSIONS_PER_DAY = int(
    os.getenv("SOCIAL_REVIEW_SUBMISSIONS_PER_DAY", "5"))
REVIEW_HIDE_REPORTS = 3
REVIEW_NOTE = (
    "Real reviews from signed-in Wersely users only — one per person, "
    "editable anytime. Wersely never seeds, buys or fakes reviews; "
    "if this list is empty, nobody has reviewed yet.")


def _review_view(conn, row, me_id: int | None) -> dict:
    helpful = conn.execute(
        "SELECT COUNT(*) c, COALESCE(SUM(user_id = ?), 0) mine"
        " FROM review_helpful WHERE review_id = ?",
        (me_id or -1, row["id"])).fetchone()
    author = conn.execute(
        "SELECT * FROM users WHERE id = ?", (row["user_id"],)).fetchone()
    return {
        "id": row["id"], "rating": row["rating"], "text": row["text"],
        "status": row["status"],
        "username": author["username"] if author else "deleted user",
        "dp_sticker": author["dp_sticker"] if author else None,
        "verified": bool(author and _premium_tier_of(author)),
        "premium_tier": _premium_tier_of(author) if author else None,
        "helpful_count": helpful["c"],
        "helpful_by_me": bool(helpful["mine"]),
        "mine": me_id is not None and row["user_id"] == me_id,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "edited": row["updated_at"] > row["created_at"] + 0.001,
    }


def _reviews_summary(conn) -> dict:
    row = conn.execute(
        "SELECT COUNT(*) c, AVG(rating) a FROM reviews"
        " WHERE status = 'live'").fetchone()
    distribution = {str(star): 0 for star in range(1, 6)}
    for r in conn.execute(
            "SELECT rating, COUNT(*) c FROM reviews"
            " WHERE status = 'live' GROUP BY rating"):
        distribution[str(r["rating"])] = r["c"]
    return {
        "count": row["c"],
        "average": round(row["a"], 2) if row["c"] and row["a"] else None,
        "distribution": distribution,
    }


def reviews_aggregate() -> dict | None:
    """schema.org AggregateRating data — only when real live reviews
    exist, so search engines never see an invented rating."""
    conn = _db()
    try:
        summary = _reviews_summary(conn)
    finally:
        conn.close()
    if not summary["count"] or summary["average"] is None:
        return None
    return {"ratingValue": summary["average"],
            "reviewCount": summary["count"],
            "bestRating": 5, "worstRating": 1}


@router.get("/reviews")
def list_reviews(limit: int = 20, offset: int = 0, sort: str = "helpful",
                 authorization: str | None = Header(default=None)):
    me = _optional_user(authorization)
    me_id = me["id"] if me else None
    limit = max(1, min(limit, 50))
    offset = max(0, offset)
    order = ("helpful_count DESC, r.created_at DESC"
             if sort == "helpful" else "r.created_at DESC")
    conn = _db()
    try:
        rows = conn.execute(
            "SELECT r.*, COUNT(h.user_id) AS helpful_count"
            " FROM reviews r"
            " LEFT JOIN review_helpful h ON h.review_id = r.id"
            " WHERE r.status = 'live' GROUP BY r.id"
            f" ORDER BY {order} LIMIT ? OFFSET ?",
            (limit, offset)).fetchall()
        mine = None
        if me_id is not None:
            my_row = conn.execute(
                "SELECT * FROM reviews WHERE user_id = ?",
                (me_id,)).fetchone()
            if my_row is not None:
                mine = _review_view(conn, my_row, me_id)
        return {"ok": True, **_reviews_summary(conn),
                "reviews": [_review_view(conn, r, me_id) for r in rows],
                "my_review": mine,
                "signed_in": me_id is not None,
                "note": REVIEW_NOTE}
    finally:
        conn.close()


class ReviewIn(BaseModel):
    rating: int = Field(ge=1, le=5)
    text: str = Field(max_length=1000)


@router.post("/reviews")
def submit_review(body: ReviewIn,
                  authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    text = " ".join(body.text.split()).strip()
    if len(text) < 3:
        raise HTTPException(400, "Write a few words about Wersely first.")
    if _looks_like_attachment(text) or _BIO_LINK_RE.search(text):
        raise HTTPException(
            400, "Reviews are plain text — no links, handles or "
                 "attachments, please.")
    conn = _db()
    try:
        now = time.time()
        if user["muted_until"] > now:
            raise HTTPException(
                403, "Posting is paused on your account after repeated "
                     "blocked messages.")
        category = moderate(text)
        if category is not None:
            conn.execute(
                "INSERT INTO moderation_log(user_id, category, created_at)"
                " VALUES (?,?,?)", (user["id"], category, now))
            if category == "child_safety":
                conn.execute(
                    "INSERT INTO reports(reporter_id, reported_id,"
                    " message_id, reason, created_at)"
                    " VALUES (?,?,NULL,?,?)",
                    (user["id"], user["id"],
                     "AUTO-FLAG: child-safety filter blocked a review.",
                     now))
            conn.commit()
            raise HTTPException(
                403, "That review was blocked and not posted — no "
                     "offensive content, phone numbers, emails, "
                     "bank/OTP/ID details or illegal activity.")
        recent = conn.execute(
            "SELECT COUNT(*) c FROM review_submissions"
            " WHERE user_id = ? AND created_at > ?",
            (user["id"], now - 86400)).fetchone()["c"]
        if recent >= REVIEW_SUBMISSIONS_PER_DAY:
            raise HTTPException(
                429, "Review update limit reached for today "
                     f"({REVIEW_SUBMISSIONS_PER_DAY}/day) — your "
                     "existing review stays as it is.")
        existing = conn.execute(
            "SELECT * FROM reviews WHERE user_id = ?",
            (user["id"],)).fetchone()
        conn.execute(
            "INSERT INTO review_submissions(user_id, created_at)"
            " VALUES (?,?)", (user["id"], now))
        if existing is None:
            cur = conn.execute(
                "INSERT INTO reviews(user_id, rating, text, created_at,"
                " updated_at) VALUES (?,?,?,?,?)",
                (user["id"], body.rating, text, now, now))
            review_id, created = cur.lastrowid, True
        else:
            # Editing keeps the status: a review hidden by reports
            # stays hidden pending owner review, it cannot be edited
            # back into public view.
            conn.execute(
                "UPDATE reviews SET rating = ?, text = ?,"
                " updated_at = ? WHERE id = ?",
                (body.rating, text, now, existing["id"]))
            review_id, created = existing["id"], False
        conn.commit()
        row = conn.execute("SELECT * FROM reviews WHERE id = ?",
                           (review_id,)).fetchone()
        hidden = row["status"] != "live"
        return {"ok": True, "created": created,
                "review": _review_view(conn, row, user["id"]),
                **_reviews_summary(conn),
                "message": ("Your review is hidden pending owner "
                            "review after reports; editing does not "
                            "unhide it." if hidden else
                            "Thanks — your real review is live. "
                            "You can edit or delete it anytime.")}
    finally:
        conn.close()


@router.delete("/reviews/me")
def delete_my_review(authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        row = conn.execute(
            "SELECT * FROM reviews WHERE user_id = ?",
            (user["id"],)).fetchone()
        if row is None:
            raise HTTPException(404, "You have no review to delete.")
        conn.execute("DELETE FROM review_helpful WHERE review_id = ?",
                     (row["id"],))
        conn.execute("DELETE FROM review_reports WHERE review_id = ?",
                     (row["id"],))
        conn.execute("DELETE FROM reviews WHERE id = ?", (row["id"],))
        conn.commit()
        return {"ok": True, **_reviews_summary(conn),
                "message": "Your review was deleted."}
    finally:
        conn.close()


def _live_review_or_404(conn, review_id: int):
    row = conn.execute(
        "SELECT * FROM reviews WHERE id = ? AND status = 'live'",
        (review_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "Review not found.")
    return row


@router.post("/reviews/{review_id}/helpful")
def toggle_review_helpful(review_id: int,
                          authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        row = _live_review_or_404(conn, review_id)
        if row["user_id"] == user["id"]:
            raise HTTPException(
                400, "That's your own review — helpful votes come "
                     "from other people.")
        cur = conn.execute(
            "DELETE FROM review_helpful WHERE review_id = ?"
            " AND user_id = ?", (review_id, user["id"]))
        if not cur.rowcount:
            conn.execute(
                "INSERT INTO review_helpful(review_id, user_id,"
                " created_at) VALUES (?,?,?)",
                (review_id, user["id"], time.time()))
        conn.commit()
        return {"ok": True,
                "review": _review_view(conn, row, user["id"])}
    finally:
        conn.close()


@router.post("/reviews/{review_id}/report")
def report_review(review_id: int,
                  authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        row = _live_review_or_404(conn, review_id)
        if row["user_id"] == user["id"]:
            raise HTTPException(
                400, "That's your own review — you can edit or "
                     "delete it instead.")
        cur = conn.execute(
            "INSERT OR IGNORE INTO review_reports(review_id,"
            " reporter_id, created_at) VALUES (?,?,?)",
            (review_id, user["id"], time.time()))
        if cur.rowcount:
            conn.execute(
                "INSERT INTO reports(reporter_id, reported_id,"
                " message_id, group_message_id, review_id, reason,"
                " created_at) VALUES (?,?,NULL,NULL,?,?,?)",
                (user["id"], row["user_id"], review_id,
                 "Review reported.", time.time()))
        count = conn.execute(
            "SELECT COUNT(*) c FROM review_reports WHERE review_id = ?",
            (review_id,)).fetchone()["c"]
        hidden = count >= REVIEW_HIDE_REPORTS
        if hidden:
            conn.execute(
                "UPDATE reviews SET status = 'hidden' WHERE id = ?",
                (review_id,))
        conn.commit()
        return {"ok": True, "hidden": hidden,
                "message": "Thanks — reported for owner review."}
    finally:
        conn.close()


# ----------------------------------------------------- coming-soon interest
COMING_SOON_FEATURES = {
    "wera-ask-pdf": "Ask Wera (your PDF)",
    "wera-summary": "Wera summary",
    "wera-translate": "Wera translate",
    "wera-write": "Wera write & rewrite",
    "wera-resume": "Wera resume maker",
    "wera-presentation": "Wera presentation maker",
    "wera-website": "Wera website builder",
    "wera-poster": "Wera poster & image maker",
    "wera-study": "Wera study helper",
    "video-calls": "Video calls",
    "stories": "Stories / status",
    "pdf-scanner": "PDF scanner",
    "mobile-apps": "Mobile apps",
    "cloud-import": "Cloud import",
    "e-signatures": "E-signatures",
    "sticker-trading": "Sticker trading",
    "merge-leagues": "Merge leagues",
    "more-languages": "More languages",
    "private-vault": "Private vault",
}


@router.get("/coming-soon/interest")
def coming_soon_interest():
    conn = _db()
    try:
        counts = {r["feature_id"]: r["c"] for r in conn.execute(
            "SELECT feature_id, COUNT(*) c FROM feature_interest"
            " GROUP BY feature_id")}
        return {"ok": True, "features": [
            {"id": fid, "name": name, "interest": counts.get(fid, 0)}
            for fid, name in COMING_SOON_FEATURES.items()]}
    finally:
        conn.close()


class InterestIn(BaseModel):
    feature_id: str
    device_id: str | None = Field(default=None, max_length=80)


@router.post("/coming-soon/interest")
def register_interest(body: InterestIn,
                      authorization: str | None = Header(default=None)):
    if body.feature_id not in COMING_SOON_FEATURES:
        raise HTTPException(404, "Unknown feature.")
    identity = None
    if authorization:
        try:
            identity = f"user:{_current_user(authorization)['id']}"
        except HTTPException:
            identity = None
    if identity is None:
        if not body.device_id or len(body.device_id) < 8:
            raise HTTPException(
                400, "Sign in or enable device storage to register "
                     "interest.")
        identity = "device:" + hashlib.sha256(
            body.device_id.encode()).hexdigest()[:32]
    conn = _db()
    try:
        cur = conn.execute(
            "INSERT OR IGNORE INTO feature_interest(feature_id,"
            " identity, created_at) VALUES (?,?,?)",
            (body.feature_id, identity, time.time()))
        conn.commit()
        count = conn.execute(
            "SELECT COUNT(*) c FROM feature_interest WHERE feature_id = ?",
            (body.feature_id,)).fetchone()["c"]
        return {"ok": True, "feature_id": body.feature_id,
                "interest": count, "already": not bool(cur.rowcount)}
    finally:
        conn.close()



# ------------------------------------------------- Premium / Ultra billing
# Razorpay Orders + Checkout (UPI/cards/netbanking/wallets as enabled on
# the owner's Razorpay account). Keys come ONLY from env
# (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET / RAZORPAY_WEBHOOK_SECRET) and
# are never hardcoded or sent to the browser except the public key id
# Checkout needs. Without keys, billing endpoints return a clear 503
# and pricing shows "payments not configured" — no fake checkout.
# Model: one-time monthly purchase (30 days), no auto-debit mandate;
# "cancel" stops renewal (access continues to period end). Signature
# verification (checkout + webhook) is HMAC-SHA256 per Razorpay docs.
import base64 as _b64
import hashlib as _hashlib
import hmac as _hmac
import json as _json_lib
import urllib.request as _urlreq

BILLING_TIERS = ("premium", "ultra")


def _billing_config() -> dict:
    return {
        "key_id": os.getenv("RAZORPAY_KEY_ID", "").strip(),
        "key_secret": os.getenv("RAZORPAY_KEY_SECRET", "").strip(),
        "webhook_secret": os.getenv(
            "RAZORPAY_WEBHOOK_SECRET", "").strip(),
        "premium_inr": int(os.getenv("PREMIUM_PRICE_INR", "149")),
        "ultra_inr": int(os.getenv("ULTRA_PRICE_INR", "399")),
        "days": int(os.getenv("PREMIUM_DAYS", "30")),
    }


def _billing_ready(cfg: dict) -> bool:
    return bool(cfg["key_id"] and cfg["key_secret"])


def _checkout_status(cfg: dict) -> str:
    """Honest checkout state for Home/Pricing.

    Paid plans always require a free Wersely login. Checkout is only
    live with Razorpay live keys; missing keys = coming soon, test
    keys = test mode (no real money).
    """
    if not _billing_ready(cfg):
        return "coming_soon"
    if cfg["key_id"].startswith("rzp_test_"):
        return "test_mode"
    return "live"


def _require_billing() -> dict:
    cfg = _billing_config()
    if not _billing_ready(cfg):
        raise HTTPException(
            503, "Payments are not configured yet — the site owner "
                 "needs to set Razorpay keys. No charge was made.")
    return cfg


def _tier_price_paise(cfg: dict, tier: str) -> int:
    return (cfg["premium_inr"] if tier == "premium"
            else cfg["ultra_inr"]) * 100


def _premium_tier_of(row) -> str | None:
    """Active tier from a users row (premium_tier/premium_until)."""
    tier = _col(row, "premium_tier")
    until = _col(row, "premium_until") or 0
    if tier in BILLING_TIERS and until > time.time():
        return tier
    return None


def _is_premium(conn, user_id: int) -> str | None:
    row = conn.execute(
        "SELECT premium_tier, premium_until FROM users WHERE id = ?",
        (user_id,)).fetchone()
    return _premium_tier_of(row) if row else None


def _create_razorpay_order(cfg: dict, amount_paise: int, receipt: str,
                           notes: dict) -> dict:
    """Create a Razorpay Order via REST (mocked in tests)."""
    payload = _json_lib.dumps({
        "amount": amount_paise, "currency": "INR",
        "receipt": receipt, "notes": notes,
    }).encode()
    req = _urlreq.Request(
        "https://api.razorpay.com/v1/orders", data=payload,
        headers={"Content-Type": "application/json"})
    auth = _b64.b64encode(
        f"{cfg['key_id']}:{cfg['key_secret']}".encode()).decode()
    req.add_header("Authorization", f"Basic {auth}")
    try:
        with _urlreq.urlopen(req, timeout=20) as res:
            return _json_lib.loads(res.read().decode())
    except Exception:
        raise HTTPException(
            502, "Could not reach Razorpay to create the order. "
                 "No charge was made — please try again.")


def _verify_checkout_signature(cfg: dict, order_id: str,
                               payment_id: str, signature: str) -> bool:
    expected = _hmac.new(
        cfg["key_secret"].encode(),
        f"{order_id}|{payment_id}".encode(),
        _hashlib.sha256).hexdigest()
    return _hmac.compare_digest(expected, signature or "")


def _activate_premium(conn, user_id: int, tier: str, days: int) -> float:
    now = time.time()
    row = conn.execute(
        "SELECT premium_tier, premium_until FROM users WHERE id = ?",
        (user_id,)).fetchone()
    current_until = (row["premium_until"] or 0) if row else 0
    # Renewing/extending: stack days on remaining time. Upgrading
    # Premium -> Ultra keeps remaining time and adds the new period.
    base = max(now, current_until)
    until = base + days * 86400
    conn.execute(
        "UPDATE users SET premium_tier = ?, premium_until = ?"
        " WHERE id = ?", (tier, until, user_id))
    conn.execute(
        "INSERT INTO subscriptions(user_id, tier, status,"
        " current_period_end, cancel_at_period_end, updated_at)"
        " VALUES (?,?,?, ?,0,?)"
        " ON CONFLICT(user_id) DO UPDATE SET tier = excluded.tier,"
        " status = 'active',"
        " current_period_end = excluded.current_period_end,"
        " cancel_at_period_end = 0, updated_at = excluded.updated_at",
        (user_id, tier, "active", until, now))
    return until


def _billing_view(conn, user) -> dict:
    cfg = _billing_config()
    tier = _premium_tier_of(user)
    sub = conn.execute(
        "SELECT * FROM subscriptions WHERE user_id = ?",
        (user["id"],)).fetchone()
    return {
        "configured": _billing_ready(cfg),
        "test_mode": cfg["key_id"].startswith("rzp_test_"),
        "checkout_status": _checkout_status(cfg),
        "checkout_live": _checkout_status(cfg) == "live",
        "login_required": True,
        "tier": tier,
        "verified": tier is not None,
        "premium_until": (_col(user, "premium_until")
                          if tier else None),
        "cancel_at_period_end": bool(
            sub and sub["cancel_at_period_end"]),
        "plans": [
            {"tier": "premium", "name": "Premium",
             "price_inr": cfg["premium_inr"], "days": cfg["days"],
             "features": [
                 "Everything in Free",
                 "Verified Premium badge ✓",
                 "Premium animated DP frame",
                 "2× Wersely coins on activity",
                 "40 groups owned · 100 members · 10 teams"]},
            {"tier": "ultra", "name": "Ultra",
             "price_inr": cfg["ultra_inr"], "days": cfg["days"],
             "features": [
                 "Everything in Premium",
                 "Ultra gold verified badge ✓",
                 "Golden animated DP frame",
                 "2× Wersely coins on activity",
                 "40 groups owned · 100 members · 10 teams"]},
        ],
        "note": ("A free Wersely login is required first; the plan "
                 "attaches to your username. Payments by Razorpay "
                 "(UPI, cards, netbanking, wallets) when checkout is "
                 "live. One-time monthly purchase — no auto-debit. "
                 + ("Checkout is coming soon and not live yet: "
                    "Razorpay keys are not configured, so no payment "
                    "can be taken." if not _billing_ready(cfg) else
                    "Test mode: use Razorpay test UPI/cards, no real "
                    "money moves." if cfg["key_id"].startswith(
                        "rzp_test_") else "")),
    }


@router.get("/billing/plans")
def billing_plans(authorization: str | None = Header(default=None)):
    cfg = _billing_config()
    out = {
        "ok": True,
        "configured": _billing_ready(cfg),
        "test_mode": cfg["key_id"].startswith("rzp_test_"),
        "checkout_status": _checkout_status(cfg),
        "checkout_live": _checkout_status(cfg) == "live",
        "login_required": True,
        "free_plan": {"tier": "free", "name": "Free", "price_inr": 0,
                      "login_required": False},
        "plans": [
            {"tier": "premium", "name": "Premium",
             "price_inr": cfg["premium_inr"], "days": cfg["days"]},
            {"tier": "ultra", "name": "Ultra",
             "price_inr": cfg["ultra_inr"], "days": cfg["days"]},
        ],
    }
    if authorization:
        try:
            user = _current_user(authorization)
            conn = _db()
            try:
                out["me"] = _billing_view(conn, user)
            finally:
                conn.close()
        except HTTPException:
            pass
    return out


@router.get("/billing/me")
def billing_me(authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        return {"ok": True, "billing": _billing_view(conn, user)}
    finally:
        conn.close()


class OrderIn(BaseModel):
    tier: str = Field(max_length=10)


@router.post("/billing/order")
def billing_order(body: OrderIn,
                  authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    if body.tier not in BILLING_TIERS:
        raise HTTPException(400, "Choose Premium or Ultra.")
    cfg = _require_billing()
    amount = _tier_price_paise(cfg, body.tier)
    receipt = f"wersely-{user['id']}-{int(time.time())}"
    order = _create_razorpay_order(cfg, amount, receipt, {
        "user_id": str(user["id"]), "username": user["username"],
        "tier": body.tier})
    order_id = order.get("id")
    if not order_id:
        raise HTTPException(502, "Razorpay did not return an order. "
                                 "No charge was made.")
    conn = _db()
    try:
        conn.execute(
            "INSERT INTO payments(user_id, tier, amount_paise, currency,"
            " razorpay_order_id, status, receipt_no, created_at)"
            " VALUES (?,?,?,?,?,?,?,?)",
            (user["id"], body.tier, amount, "INR", order_id,
             "created", receipt, time.time()))
        conn.commit()
    finally:
        conn.close()
    return {
        "ok": True, "key_id": cfg["key_id"], "order_id": order_id,
        "amount": amount, "currency": "INR", "tier": body.tier,
        "name": "Wersely", "description": f"Wersely {body.tier.title()}"
        f" · {cfg['days']} days",
        "prefill": {"name": user["username"]},
        "test_mode": cfg["key_id"].startswith("rzp_test_"),
    }


class VerifyIn(BaseModel):
    razorpay_order_id: str = Field(max_length=80)
    razorpay_payment_id: str = Field(max_length=80)
    razorpay_signature: str = Field(max_length=200)


@router.post("/billing/verify")
def billing_verify(body: VerifyIn,
                   authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    cfg = _require_billing()
    if not _verify_checkout_signature(
            cfg, body.razorpay_order_id, body.razorpay_payment_id,
            body.razorpay_signature):
        raise HTTPException(400, "Payment signature verification "
                                 "failed. If money was deducted, it is "
                                 "auto-refunded by Razorpay/bank; "
                                 "contact support with the payment id.")
    conn = _db()
    try:
        pay = conn.execute(
            "SELECT * FROM payments WHERE razorpay_order_id = ?"
            " AND user_id = ?",
            (body.razorpay_order_id, user["id"])).fetchone()
        if pay is None:
            raise HTTPException(404, "Order not found for this account.")
        if pay["status"] != "paid":
            conn.execute(
                "UPDATE payments SET status = 'paid',"
                " razorpay_payment_id = ?, paid_at = ? WHERE id = ?",
                (body.razorpay_payment_id, time.time(), pay["id"]))
            until = _activate_premium(conn, user["id"], pay["tier"],
                                      cfg["days"])
            conn.commit()
        else:
            until = _col(user, "premium_until")
        fresh = conn.execute("SELECT * FROM users WHERE id = ?",
                             (user["id"],)).fetchone()
        return {"ok": True, "tier": pay["tier"],
                "premium_until": until,
                "billing": _billing_view(conn, fresh)}
    finally:
        conn.close()


@router.post("/billing/webhook")
async def billing_webhook(request: Request):
    cfg = _billing_config()
    if not cfg["webhook_secret"]:
        raise HTTPException(503, "Webhook secret not configured.")
    raw = await request.body()
    signature = request.headers.get("x-razorpay-signature", "")
    expected = _hmac.new(cfg["webhook_secret"].encode(), raw,
                         _hashlib.sha256).hexdigest()
    if not _hmac.compare_digest(expected, signature):
        raise HTTPException(400, "Invalid webhook signature.")
    try:
        event = _json_lib.loads(raw.decode() or "{}")
    except ValueError:
        raise HTTPException(400, "Invalid webhook payload.")
    event_id = request.headers.get("x-razorpay-event-id", "")
    event_type = event.get("event", "")
    entity = ((event.get("payload") or {}).get("payment") or {}).get(
        "entity") or {}
    order_id = entity.get("order_id")
    payment_id = entity.get("id")
    conn = _db()
    try:
        if event_id:
            cur = conn.execute(
                "INSERT OR IGNORE INTO webhook_events(event_id,"
                " event_type, created_at) VALUES (?,?,?)",
                (event_id, event_type, time.time()))
            if not cur.rowcount:
                conn.commit()
                return {"ok": True, "duplicate": True}
        pay = None
        if order_id:
            pay = conn.execute(
                "SELECT * FROM payments WHERE razorpay_order_id = ?",
                (order_id,)).fetchone()
        if pay is not None and event_type in (
                "payment.captured", "order.paid",
                "subscription.activated", "subscription.charged"):
            if pay["status"] != "paid":
                conn.execute(
                    "UPDATE payments SET status = 'paid',"
                    " razorpay_payment_id = COALESCE(?,"
                    " razorpay_payment_id), paid_at = ? WHERE id = ?",
                    (payment_id, time.time(), pay["id"]))
                _activate_premium(conn, pay["user_id"], pay["tier"],
                                  cfg["days"])
        elif pay is not None and event_type == "payment.failed":
            conn.execute(
                "UPDATE payments SET status = 'failed' WHERE id = ?"
                " AND status != 'paid'", (pay["id"],))
        elif event_type.startswith("refund.") and payment_id:
            row = conn.execute(
                "SELECT * FROM payments WHERE razorpay_payment_id = ?",
                (payment_id,)).fetchone()
            if row is not None:
                conn.execute(
                    "UPDATE payments SET status = 'refunded'"
                    " WHERE id = ?", (row["id"],))
                conn.execute(
                    "UPDATE subscriptions SET status = 'refunded',"
                    " updated_at = ? WHERE user_id = ?",
                    (time.time(), row["user_id"]))
                conn.execute(
                    "UPDATE users SET premium_tier = NULL,"
                    " premium_until = NULL WHERE id = ?",
                    (row["user_id"],))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


@router.post("/billing/cancel")
def billing_cancel(authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        if _premium_tier_of(user) is None:
            raise HTTPException(400, "No active Premium/Ultra plan.")
        conn.execute(
            "UPDATE subscriptions SET cancel_at_period_end = 1,"
            " updated_at = ? WHERE user_id = ?",
            (time.time(), user["id"]))
        conn.commit()
        return {"ok": True,
                "message": "Renewal cancelled. Your plan stays active "
                           "until its expiry date; no auto-debit ever "
                           "happens on Wersely.",
                "billing": _billing_view(conn, user)}
    finally:
        conn.close()


@router.get("/billing/invoices")
def billing_invoices(authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        rows = conn.execute(
            "SELECT * FROM payments WHERE user_id = ?"
            " ORDER BY id DESC LIMIT 50", (user["id"],)).fetchall()
        return {"ok": True, "invoices": [{
            "id": r["id"], "tier": r["tier"],
            "amount_inr": r["amount_paise"] / 100,
            "currency": r["currency"], "status": r["status"],
            "receipt_no": r["receipt_no"],
            "razorpay_order_id": r["razorpay_order_id"],
            "razorpay_payment_id": r["razorpay_payment_id"],
            "created_at": r["created_at"], "paid_at": r["paid_at"],
        } for r in rows]}
    finally:
        conn.close()

# ------------------------------------------------- rules & consent exchange
COMMUNITY_RULES = {
    "terms_version": TERMS_VERSION,
    "live_now": (
        "Friends & Chat is live now in the deployed edition — it is not "
        "coming soon. Create a free Social profile, send or accept friend "
        "requests, chat with unlimited messages that disappear after "
        "24 hours, make audio-only voice calls (live now), group chat ""with accepted friends (live now), listen to original tracks ""together, react to messages, earn streaks/coins/badges, and ""(if you opt in) receive anonymous questions. Video calls are " "coming soon (concept preview only) — they are not live yet. "
        "Wera AI (Ask Wera, summary, translate, write/rewrite, "
        "resume, presentation maker, website builder, poster/image "
        "maker, study helper) is also coming soon (concept preview "
        "+ Notify me only) — Wera AI is not live yet, and documents "
        "are never used for training."
    ),
    "summary": (
        "Friends & Chat is live now. Wersely Social is optional and free; PDF tools never need an "
        "account. Create a profile with just a username and password (no "
        "email), add an optional bio, and choose whether you are open to "
        "add friends. Your username is chosen once and is permanent — "
        "choose carefully, it can't be changed later; everything else is "
        "asked once at setup and edited only in your profile/settings. "
        "Chat is friends-only (after a request is accepted), including ""live group chat with accepted friends, "
        "with unlimited messages per day, and accepted friends can make "
        "audio-only voice calls (live now, peer-to-peer; Wersely never ""records or "
        "monitors calls). Messages disappear after "
        "24 hours: each message is deleted from the live database 24 "
        "hours after it was sent, for both people (friends and accounts "
        "remain; report/moderation metadata is kept without the deleted "
        "message text, and screenshots cannot be recalled). Chat has a "
        "best-effort screenshot shield (blanking on focus loss/print, "
        "PrintScreen blanking, copy lock, viewer watermark), but a "
        "browser cannot fully block screenshots and the other person "
        "could photograph their screen. You can "
        "permanently delete your "
        "account and all its social data (including coins, badges, "
        "reactions and anonymous questions) at any time from your profile "
        "(password + explicit confirmation); the username then becomes "
        "available again for a completely fresh start. These rules reduce "
        "risk; they are not a legal guarantee, and automated filtering is "
        "not perfect. Wersely provides safety tools (friends-only chat, "
        "server-side blocking, consent-based handle exchange, block/report) "
        "but cannot guarantee the identity, behaviour or safety of any "
        "user, on or off Wersely. You are responsible for your own "
        "actions and decisions when socialising: who you accept, what you "
        "share, and any contact off the platform."
    ),
    "allowed": [
        "Kind conversation with accepted friends, from any region. "
        "Messages disappear after 24 hours (deleted 24 hours after "
        "sending, for both people).",
        "Live group chat with accepted friends (create a group, add "
        "friends, owner/admin manage members; text + picker GIFs only, "
        "reactions, popups, messages disappear after 24 hours).",
        "Audio-only voice calls with accepted friends (never with "
        "strangers or blocked users). Calls are peer-to-peer and are "
        "not recorded or monitored by Wersely; ringing stops after "
        "45 seconds if unanswered.",
        "Text messages and GIFs chosen from the built-in Wersely GIF "
        "picker (original Wersely animated GIFs only).",
        "A short public bio and being listed in People — only if you "
        "choose to be open to add friends; turn it off anytime to hide "
        "from the directory and stop new requests (existing friends and "
        "chat are unaffected).",
        "Sharing a social-media handle only through 'Exchange socials', "
        "when both people explicitly accept.",
        "Reacting to a friend's message with an emoji (one reaction "
        "per person per message; reactions disappear with the message "
        "after 24 hours).",
        "Listening together with an accepted friend to Wersely's "
        "built-in original generated tracks — the host controls "
        "playback; no copyrighted music and no external links.",
        "Solving the daily hard puzzle (one attempt a day, timed, "
        "coins + leaderboard points for correct answers).",
        "Sending one anonymous compliment per friend per day.",
        "Posting anonymously on the confessions wall (24-hour "
        "auto-delete, reactions, report/delete; identity hidden "
        "publicly, stored server-side for abuse handling).",
        "Creating/joining a team workspace for announcements and "
        "activity counts (never document storage).",
        "Earning daily streaks, fun-only Wersely coins and badges, "
        "spinning the daily wheel once a day, and spending coins on "
        "cosmetic accents/frames/character tokens. Coins have no cash "
        "value and are never sold.",
        "Opening an anonymous question box on your profile (opt-in) "
        "and answering or deleting questions publicly; or asking "
        "someone whose box is open. Askers are anonymous to the "
        "profile owner.",
        "Leaving one honest 1-5 star review of Wersely (signed-in "
        "users only; editable or deletable anytime) and marking other "
        "people's reviews helpful.",
        "Blocking or reporting anyone, at any time, for any reason.",
        "Deleting your account and all its social data permanently, at any "
        "time, from your profile — or resetting only this device's local "
        "profile (stickers, wallpaper, recent tools) without deleting the "
        "account.",
    ],
    "not_allowed": [
        "Phone numbers (any country format, including spelled out), email "
        "addresses, home addresses, or off-platform contact details in chat "
        "or in your bio (no links or social handles in bios either).",
        "Bank account, card, UPI, OTP, PIN or password details; government "
        "ID numbers (Aadhaar, PAN, SSN, passport, etc.).",
        "Offensive, hateful, sexual, threatening or harassing content.",
        "Sexual content involving minors — zero tolerance, immediate long "
        "mute and flagging for review; may be reported to authorities where "
        "required by law.",
        "Illegal or harmful activity: drugs, weapons, fraud/scams, hacking, "
        "fake documents, gambling promotion, extremist praise, or "
        "encouraging self-harm.",
        "Abusing anonymous questions (harassment, personal data, spam) "
        "— askers are anonymous to the owner but their account is "
        "stored server-side, so questions can be reported, the asker "
        "blocked, and abuse reviewed/muted/banned.",
        "Posting personal details about anyone, harassment or "
        "illegal content on the confessions wall, or trying to "
        "identify anonymous posters.",
        "Cheating gamification (fake activity, multiple accounts to "
        "farm coins/spins) — coins, badges and unlocks may be removed.",
        "Fake, bought, incentivised or multiple-account reviews, or "
        "reviewing on someone else's behalf — reviews must be your own "
        "honest experience; fake reviews are removed and accounts may "
        "be muted or banned.",
        "Spam, impersonation (including reserved or look-alike usernames), "
        "or repeatedly re-requesting after a decline.",
        "Harassing, threatening or abusive behaviour on voice calls, "
        "calling repeatedly after a decline, or recording a call "
        "without the other person's consent where the law requires it. "
        "Wersely cannot hear or moderate calls — block and report "
        "anyone who misbehaves.",
        "Attachments of any kind in chat: no files, images, videos, "
        "documents, voice notes, user-supplied GIF/media URLs, data URLs "
        "or pasted file data. The only visual messages are GIFs picked "
        "from the built-in catalog.",
        "Uploading or sharing content you don't have the rights to use "
        "(for example as a wallpaper or in a PDF you distribute). You are "
        "responsible for the rights in anything you upload.",
    ],
    "moderation": (
        "Messages are checked on the server before delivery. Blocked "
        "messages are never stored as chat messages or delivered. Each "
        "blocked attempt is a strike; 3 strikes pause chat (1 hour, then "
        "24 hours, then 7 days). Severe violations pause chat immediately. "
        "The owner may mute or ban accounts and review reports. Automated "
        "filtering is not perfect — please block and report anything it misses. "
        "Messages disappear after 24 hours, so report anything harmful "
        "before it expires; report/moderation metadata (who, when, "
        "category, strikes) is kept for safety without retaining the "
        "deleted message text."
    ),
    "message_retention": (
        "Messages disappear after 24 hours. Every text/GIF message is "
        "deleted from the live database 24 hours after it was sent, for "
        "both people; expired messages are never shown again, including "
        "in conversation previews. Friends, accounts and consent-based "
        "social exchanges remain. Report and moderation metadata (who, "
        "when, category, strikes) is kept for safety, without the "
        "deleted message text. Blocked messages are never stored. "
        "Screenshots or copies outside Wersely cannot be recalled, and "
        "host backups/snapshots, if the owner enabled them, may persist "
        "until the provider rotates them. Chats are checked on the "
        "server before delivery for safety, so they are not end-to-end "
        "encrypted."
    ),
    "screenshot_protection": (
        "Chat screenshot protection is best-effort only. The chat blanks "
        "when the tab or window loses focus or printing starts, "
        "PrintScreen blanks it and attempts to clear the clipboard, "
        "selection/copy/context-menu/long-press in the message list is "
        "locked, printing blanks the chat, and a faint repeating "
        "watermark shows the viewer's username and date so captures are "
        "traceable. But a web page cannot guarantee a blank operating-"
        "system screenshot: a browser cannot fully block screenshots, "
        "and the other person could photograph their screen with "
        "another device. Never share anything you could not bear being "
        "kept; screenshots or copies outside Wersely cannot be recalled."
    ),
    "voice_calls": (
        "Voice calls are audio-only, peer-to-peer (WebRTC) and only "
        "between accepted friends — blocked users cannot call you, and "
        "blocking someone ends any ringing or active call with them. "
        "Wersely only relays the connection setup (signaling) after "
        "checking you are friends; your voice travels directly between "
        "the two browsers, encrypted in transit, and is never recorded, "
        "monitored, transcribed or stored by Wersely, and no call "
        "history is kept (signaling is held in memory only and erased "
        "when the call ends or ringing expires after 45 seconds). If "
        "the site owner configures a TURN relay, encrypted audio may "
        "pass through that relay on strict networks; it still cannot "
        "listen in. Without TURN, calls on some strict NAT/firewall "
        "networks may fail to connect. Because calls are not monitored, "
        "Wersely cannot hear abuse on a call: you are responsible for "
        "who you talk to and what you say, the other person could "
        "record on their own device, and you should end the call, "
        "block and report if anything feels wrong. Microphone access "
        "is asked by your browser only when you start or accept a call."
    ),
    "group_chat": (
        "Group chat is live now. Create a group with a name and emoji "
        "and add accepted friends (owner/admins can add or remove "
        "members; the owner can delete the group; anyone can leave). "
        "Group messages are text and built-in picker GIFs only — no "
        "attachments or links — and pass the same server-side safety "
        "filter as 1:1 chat (offensive content, phone numbers, "
        "emails, bank/OTP/ID details and illegal activity are blocked "
        "before delivery, with the same strikes/mutes). Reactions and "
        "message popups work in groups, unread counts are shown, and "
        "every group message auto-deletes after 24 hours. Blocking "
        "and reporting stay individual: messages from someone you "
        "blocked are hidden from you in groups too, and you can "
        "report a person (and their group message) at any time. "
        "Video calls are coming soon as a concept preview only and "
        "are not live; voice calls are live and audio-only."
    ),
    "premium": (
        "Premium (₹149 for 30 days) and Ultra (₹399 for 30 days) are "
        "optional paid plans. A free Wersely login is required first: "
        "create your username, sign in, then choose a plan so it "
        "attaches to your account; paid plans cannot be bought as a "
        "guest. Checkout is not live until Razorpay keys are "
        "configured by the owner — Home and Pricing show coming soon, "
        "test mode, or live status honestly, and no payment is taken "
        "while checkout is not live. When live, payment is via "
        "Razorpay (UPI/cards/netbanking/wallets). One-time monthly "
        "purchase for 30 days — no auto-debit mandate; cancelling "
        "stops renewal and access continues to expiry. Benefits: "
        "verified badge (gold for Ultra; Wera AI is positioned for "
        "Ultra when it launches — coming soon, not live yet, and not "
        "included in any plan today), premium/golden animated DP "
        "frame, 2x activity coins, and bigger group/team limits "
        "(40 groups owned, 100 group members, 10 teams). Core PDF "
        "tools and Friends & Chat stay free. Refunds: "
        "duplicate/failed-but-debited payments are auto-refunded by "
        "Razorpay/bank; for a paid plan that did not activate, contact "
        "support with the payment id for refund or activation. "
        "Activated plans are generally non-refundable for the period "
        "used, except where law requires otherwise."
    ),
    "message_alerts": (
        "When you are signed in, Wersely can show an in-app popup when "
        "a friend messages you in 1:1 or group chat (sender/group name ""and a short preview; "
        "tap to open that chat), with an optional gentle sound and "
        "optional browser notifications while a Wersely tab is open. "
        "You can hide preview text in popups/notifications in your "
        "Friends profile settings. Alerts never show for your own "
        "messages or for the chat you already have open."
    ),
    "gamification": (
        "Daily streaks, Wersely coins, badges and the daily spin wheel "
        "are a fun layer stored on your Social account. Activity "
        "(merges, tools, daily check-in) earns capped coins; the spin "
        "is decided on the server once per day; coins can unlock "
        "cosmetic theme accents, a DP frame or a character token. "
        "Coins have no cash or real-world value, cannot be bought, "
        "sold or transferred, and may be adjusted if abused. Guests "
        "without an account keep a local-only fallback in their "
        "browser that does not sync."
    ),
    "listen_together": (
        "Listen together is friends-only: one friend hosts, the other "
        "joins, and both hear the same built-in original Wersely "
        "generated track (composed in your browser with WebAudio — no "
        "copyrighted music, no external links, nothing uploaded). The "
        "host controls play/pause/track; positions sync approximately "
        "by polling, so small timing differences are normal. Sessions "
        "are held in server memory only and end when either person "
        "leaves or blocks the other; no listening history is kept."
    ),
    "anonymous_questions": (
        "The anonymous question box is opt-in: only profiles that turn "
        "it on can receive questions. Askers are anonymous to the "
        "profile owner — the owner never sees who asked — but the "
        "asker's account id IS stored server-side so abuse can be "
        "reported, the asker blocked (without revealing them), and "
        "violations reviewed, muted or banned. Questions and public "
        "answers pass the same safety filter as chat (no offensive "
        "content, phone numbers, emails, bank/OTP/ID details or "
        "illegal activity) and are rate-limited. Owners choose which "
        "questions to answer publicly on their profile and can delete "
        "any question. You are responsible for what you ask and "
        "answer; Wersely cannot guarantee any user's behaviour."
    ),
    "confessions": (
        "The confessions wall is for signed-in users posting "
        "anonymously: your identity is hidden publicly, but your "
        "account id is stored server-side so abuse can be reported, "
        "reviewed and acted on (mutes/bans). Posts pass the same "
        "safety filter as chat (no offensive content, phone numbers, "
        "emails, bank/OTP/ID details or illegal activity), are "
        "rate-limited, can be reacted to and reported (3 reports "
        "hide a post pending review), can be deleted by their "
        "author, and auto-delete after 24 hours. Disclaimer: "
        "confessions are other users' words — Wersely cannot "
        "guarantee their truth or any user's behaviour, and you are "
        "responsible for what you post. Never post personal details "
        "about yourself or anyone else."
    ),
    "daily_puzzle": (
        "One hard puzzle a day from Wersely's bank of 1000 original "
        "generated questions (math, sequences, logic, patterns — no "
        "copied quiz content), the same for everyone that day. The "
        "timer starts when you open it, you answer once, and the "
        "server checks it. Correct answers earn coins and points and "
        "count toward your streak; daily and all-time leaderboards "
        "show usernames, points and times."
    ),
    "compliments": (
        "You can send one anonymous compliment per friend per day, "
        "from Wersely's original compliment bank or your own filtered "
        "words. The receiver sees the compliment, never who sent it; "
        "the sender's account is stored server-side only so abuse "
        "can be handled. Custom compliments pass the same safety "
        "filter as chat."
    ),
    "teams": (
        "Team workspaces let you create a team, invite members by "
        "username, set owner/admin/member roles, see member activity "
        "counts (merges/tools/streaks) and post announcements "
        "(safety-filtered). Teams never store or share documents: "
        "PDFs stay private and are processed temporarily as always. "
        "Owners can remove members or delete the team; members can "
        "leave anytime."
    ),
    "reactions": (
        "You can react to a friend's message with one emoji (change "
        "or remove it anytime). Both friends see reaction counts and "
        "who reacted. Reactions are deleted together with the "
        "message after 24 hours."
    ),
    "reviews": (
        "Reviews are real or they do not exist: only signed-in users "
        "can leave one 1-5 star review each (editable or deletable "
        "anytime), the public average and count are computed from "
        "live reviews in the database, and Wersely never seeds, buys "
        "or fakes reviews — an empty list honestly means nobody has "
        "reviewed yet. Review text passes the same safety filter as "
        "chat (no offensive content, phone numbers, emails, "
        "bank/OTP/ID details, illegal activity, links or handles), "
        "submissions are rate-limited, other users can mark a review "
        "helpful (one vote each, never your own) or report it, and "
        "3 distinct reports hide a review pending owner review. "
        "Your username and DP show with your review; deleting your "
        "account deletes your review and votes. Reviews are other "
        "users' opinions — Wersely cannot guarantee their truth, "
        "and you are responsible for what you write."
    ),
    "socialising_responsibility": (
        "Wersely provides safety tools — friends-only chat after a request "
        "is accepted, server-side blocking of offensive/personal-data/"
        "illegal messages, consent-based handle exchange, and block/report "
        "— but Wersely cannot guarantee the identity, behaviour or safety "
        "of any user, on Wersely or anywhere else. People may not be who "
        "they claim to be. You are responsible for your own actions and "
        "decisions when socialising: who you accept as a friend, what you "
        "share, whether you exchange handles, and any contact or meeting "
        "off the platform. Never share your phone number, password, OTP, "
        "money, bank details or home address. If anything feels wrong, "
        "stop, block and report — and contact local authorities in an "
        "emergency. To the extent permitted by law, Wersely is not "
        "responsible for other users' actions or for interactions that "
        "move off Wersely."
    ),
    "exchange_socials": (
        "Handles are revealed only after both people accept, with the terms "
        "version and timestamps recorded as a consent record. Either person "
        "can decline (nothing is shared) or revoke later (handles are hidden "
        "again). Wersely does not verify anyone's identity or handle. Sharing "
        "is your choice and your responsibility: only accept if you are "
        "comfortable, and never share phone numbers, passwords, OTPs, money "
        "or your address off-platform either. Wersely cannot guarantee "
        "the other person's identity, behaviour or safety on or off the "
        "platform; exchanging handles and any off-platform contact are "
        "your decisions and your responsibility. Block and report if "
        "anything feels wrong."
    ),
    "terms": [
        "Your username is permanent: it is selected once when you create "
        "your profile and cannot be changed afterwards, so friends can "
        "always recognise you and impersonation stays hard. Reserved and "
        "confusingly similar names are refused at creation.",
        "You are responsible for your own actions and decisions when "
        "socialising — who you accept, what you share, whether you "
        "exchange handles, who you voice-call and what you say on calls, "
        "and any contact off Wersely — and for what you send. Voice "
        "calls are audio-only, friends-only and peer-to-peer; Wersely "
        "does not record or monitor them and keeps no call history, so "
        "it cannot verify what was said on a call. End, block and "
        "report if a call feels wrong. Wersely provides safety tools but cannot guarantee the "
        "identity, behaviour or safety of any user, on or off the "
        "platform, and does not verify identity. Never share phone "
        "numbers, passwords, OTPs, money or your address; block and "
        "report if anything feels wrong. To the extent permitted by law, "
        "Wersely is not liable for other users' actions or for "
        "interactions that move off Wersely.",
        "You must be at least 13 years old, or the minimum age required by "
        "your local law, whichever is higher.",
        "Accounts that break these rules may be muted, suspended or banned, "
        "and content may be removed, without notice where safety requires it.",
        "Messages disappear after 24 hours: each message is deleted "
        "from the live database 24 hours after it was sent, for both "
        "people. Friends and accounts remain, and report/moderation "
        "metadata is kept without the deleted message text. Screenshots "
        "cannot be recalled. Chat screenshot protection is best-effort "
        "only (blanking on focus loss/print, PrintScreen blanking, copy "
        "lock, viewer watermark): a browser cannot fully block "
        "screenshots, and the other person could photograph their screen.",
        "Account deletion is permanent and cannot be undone: your profile, "
        "bio, DP, friends and requests, blocks, chat messages (sent and "
        "received), consent exchanges, your review and helpful votes, "
        "reports involving your account and "
        "moderation strikes are deleted from the live database, friends no "
        "longer see you, and your username becomes available again. "
        "Anything already seen by others (screenshots, handles already "
        "exchanged) cannot be recalled. If you return, you create a "
        "brand-new profile and one-time setup, like a new person.",
        "These terms may change; the version you accepted is recorded. "
        "Continuing to use Friends & Chat after a change means you accept "
        "the updated terms.",
    ],
    "privacy": (
        "Social data stored: username, hashed password, auto-detected region (used silently for festival greetings, never shown on profiles/People/friends/chat; manual override only in homepage settings), sticker DP, "
        "optional bio and open-to-friends status (both public only by your "
        "choice — bio and username/DP appear in the People directory while "
        "you are open; turning open off hides you from the directory/search "
        "and blocks new requests), optional rank display toggle, "
        "optional gender (only if you choose it; private by default, never "
        "shown to other users — only your DP sticker shows — and used only "
        "to choose your anime character reward pool and starter DP; never for ads, pricing "
        "or access; changeable and deletable anytime), "
        "friendships, chat messages (Messages disappear after 24 hours: "
        "each message is deleted from the live database 24 hours after "
        "it was sent, for both people, and expired messages are never "
        "shown again), reports and moderation categories (metadata kept "
        "for safety, without deleted or blocked message text), and "
        "exchange consent records, group memberships/roles and group ""messages (auto-deleted after 24 hours, like 1:1 chat), message ""reactions (deleted with "
        "their message after 24 hours), anonymous questions and "
        "answers (the asker's account id is stored server-side for "
        "abuse reporting/blocking/review but is never shown to the "
        "profile owner; answered Q&As are public on the profile), "
        "and gamification progress (streak, coins, badges, spins, "
        "puzzle attempts/points — leaderboards show username, points "
        "and time), compliments sent/received (sender stored "
        "server-side for abuse handling, never shown to the "
        "receiver), team memberships/roles/announcements/activity "
        "counts (teams never store documents), your public review "
        "(rating, text, username/DP, helpful votes and reports; "
        "deleted with your account), confessions "
        "(author id stored server-side for abuse handling, never "
        "shown publicly; auto-deleted after 24 hours), and "
        "coming-soon interest registrations, "
        "unlocks). Listen-together session state is held in server "
        "memory only and no listening history is kept. Voice-call signaling (connection "
        "setup data, which can include network addresses) is held in "
        "server memory only while a call rings/connects and is erased "
        "when the call ends or ringing expires; call audio is "
        "peer-to-peer and is never recorded, monitored or stored, and "
        "no call history is kept. Message-alert preferences (sound, "
        "hide-preview) and browser-notification permission live only "
        "in your browser. PDF documents "
        "are never stored. Blocked messages are not stored. Social data is "
        "kept until you delete your account (profile → Delete my account & "
        "all data; password + explicit confirmation; permanent, with the "
        "cascade described in the Terms), chat messages reach 24 hours "
        "old, the owner removes it, or the "
        "database is reset (see README for the hosting caveat). Deletion "
        "removes your data from the live database immediately; copies "
        "outside the app — host backups or snapshots if the owner enabled "
        "them, which may persist until the provider rotates them, and "
        "anything other people already saw or screenshot — cannot be "
        "recalled by Wersely. 'Reset this device' clears only this "
        "browser's local profile, stickers/rank, wallpaper and recent "
        "tools; it does not delete your account. Never share secrets in "
        "chat — even 'private' chats can be screenshot by the other person. "
        "Screenshot protection is best-effort: chat blanks on focus "
        "loss/print, PrintScreen blanks it and tries to clear the "
        "clipboard, message selection/copy is locked, and a faint "
        "watermark shows the viewer's username and date — but a browser "
        "cannot fully block screenshots, and the other person could "
        "photograph their screen. "
        "Wersely cannot guarantee who another user really is or how they "
        "will behave with anything you share, on or off the platform: "
        "you are responsible for your socialising decisions, so never "
        "share phone numbers, passwords, OTPs, money or your address, "
        "and block/report if anything feels wrong."
    ),
    "copyright": (
        "Wersely's built-in content is original: the brand, interface, "
        "anime characters/stickers, wallpapers, GIFs, greetings, memes "
        "and text were created for Wersely, and no copyrighted "
        "characters, artwork, photos, music or GIFs are included. "
        "Open-source libraries and fonts are used under their licences "
        "(see THIRD_PARTY_NOTICES in the source package); platform names "
        "mentioned for compatibility (e.g. social platforms you may "
        "exchange handles for) belong to their owners and imply no "
        "endorsement. Anything you upload (PDFs, images, wallpapers) "
        "stays yours and is your responsibility: only upload content you "
        "have the rights to use. If you believe content on Wersely "
        "infringes your copyright, contact the site owner at the "
        "copyright/DMCA contact listed on the website/README with the "
        "work, the location, and your contact details, and it will be "
        "reviewed and removed where appropriate. This statement reduces "
        "risk; it is not a legal guarantee."
    ),
}


@router.get("/rules")
def rules():
    """Public Community Rules + Terms & Privacy (plain language)."""
    return {"ok": True, **COMMUNITY_RULES}


_HANDLE_RE = re.compile(r"^@?[A-Za-z0-9][A-Za-z0-9._\-]{1,29}$")


def _clean_handle(handle: str) -> str:
    handle = (handle or "").strip()
    digits = re.sub(r"\D", "", handle)
    if (not _HANDLE_RE.match(handle) or len(digits) >= 7
            or "@" in handle[1:] or "://" in handle or "/" in handle
            or moderate(handle) is not None):
        raise HTTPException(
            400,
            "Please enter only your social handle (letters, numbers, . _ -). "
            "Phone numbers, emails and links are not allowed.",
        )
    return handle.lstrip("@")


def _exchange_view(row: sqlite3.Row, me_id: int) -> dict:
    """Handles are visible ONLY to both participants after both accepted."""
    accepted = row["status"] == "accepted"
    return {
        "id": row["id"],
        "platform": row["platform"],
        "status": row["status"],
        "terms_version": row["terms_version"],
        "i_am_requester": row["requester_id"] == me_id,
        "requester_id": row["requester_id"],
        "recipient_id": row["recipient_id"],
        "requester_handle": row["requester_handle"] if accepted else None,
        "recipient_handle": row["recipient_handle"] if accepted else None,
        "my_handle": (row["requester_handle"] if row["requester_id"] == me_id
                      else row["recipient_handle"]) if accepted else None,
        "their_handle": (row["recipient_handle"] if row["requester_id"] == me_id
                         else row["requester_handle"]) if accepted else None,
        "requester_consented_at": row["requester_consented_at"],
        "recipient_consented_at": row["recipient_consented_at"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


class ExchangeIn(BaseModel):
    platform: str
    handle: str = Field(min_length=2, max_length=40)
    terms_accepted: bool = False


class ExchangeAcceptIn(BaseModel):
    handle: str = Field(min_length=2, max_length=40)
    terms_accepted: bool = False


@router.post("/chat/{other_id}/exchange")
def request_exchange(other_id: int, body: ExchangeIn,
                     authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    if body.platform not in EXCHANGE_PLATFORMS:
        raise HTTPException(
            400, "Choose a supported platform. Phone-linked messengers "
                 "(WhatsApp/Telegram/Signal) cannot be exchanged.")
    if not body.terms_accepted:
        raise HTTPException(
            400, "Please confirm you understand the exchange safety terms.")
    handle = _clean_handle(body.handle)
    conn = _db()
    try:
        _require_friends(conn, user["id"], other_id)
        now = time.time()
        if user["muted_until"] > now:
            raise HTTPException(403, "Chat is paused on your account right now.")
        pending = conn.execute(
            """SELECT 1 FROM social_exchanges
               WHERE status = 'pending' AND platform = ?
                 AND ((requester_id = ? AND recipient_id = ?)
                   OR (requester_id = ? AND recipient_id = ?))""",
            (body.platform, user["id"], other_id, other_id, user["id"]),
        ).fetchone()
        if pending:
            raise HTTPException(
                409, "An exchange request for this platform is already pending.")
        recent = conn.execute(
            """SELECT MAX(updated_at) AS t FROM social_exchanges
               WHERE status IN ('declined', 'revoked')
                 AND ((requester_id = ? AND recipient_id = ?)
                   OR (requester_id = ? AND recipient_id = ?))""",
            (user["id"], other_id, other_id, user["id"]),
        ).fetchone()
        if recent and recent["t"] and now - recent["t"] < EXCHANGE_COOLDOWN_SECONDS:
            hours = max(1, round((EXCHANGE_COOLDOWN_SECONDS - (now - recent["t"])) / 3600))
            raise HTTPException(
                429, f"They declined or revoked an exchange recently. "
                     f"Please wait about {hours} hour(s) before asking again.")
        cur = conn.execute(
            """INSERT INTO social_exchanges(requester_id, recipient_id, platform,
               requester_handle, status, terms_version, requester_consented_at,
               created_at, updated_at) VALUES (?,?,?,?,'pending',?,?,?,?)""",
            (user["id"], other_id, body.platform, handle, TERMS_VERSION, now, now, now),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM social_exchanges WHERE id = ?",
                           (cur.lastrowid,)).fetchone()
        return {"ok": True, "exchange": _exchange_view(row, user["id"]),
                "message": "Exchange request sent. Handles stay hidden unless "
                           "they accept too."}
    finally:
        conn.close()


@router.get("/chat/{other_id}/exchanges")
def list_exchanges(other_id: int, authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        _require_friends(conn, user["id"], other_id)
        rows = conn.execute(
            """SELECT * FROM social_exchanges
               WHERE (requester_id = ? AND recipient_id = ?)
                  OR (requester_id = ? AND recipient_id = ?)
               ORDER BY id DESC LIMIT 20""",
            (user["id"], other_id, other_id, user["id"]),
        ).fetchall()
        return {"ok": True,
                "exchanges": [_exchange_view(r, user["id"]) for r in rows]}
    finally:
        conn.close()


def _exchange_or_404(conn: sqlite3.Connection, exchange_id: int,
                     user_id: int) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM social_exchanges WHERE id = ?",
                       (exchange_id,)).fetchone()
    if row is None or user_id not in (row["requester_id"], row["recipient_id"]):
        raise HTTPException(404, "Exchange request not found.")
    return row


@router.post("/exchanges/{exchange_id}/accept")
def accept_exchange(exchange_id: int, body: ExchangeAcceptIn,
                    authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    if not body.terms_accepted:
        raise HTTPException(
            400, "Please confirm you understand the exchange safety terms.")
    handle = _clean_handle(body.handle)
    conn = _db()
    try:
        row = _exchange_or_404(conn, exchange_id, user["id"])
        if row["status"] != "pending" or row["recipient_id"] != user["id"]:
            raise HTTPException(409, "This exchange cannot be accepted.")
        _require_friends(conn, user["id"], row["requester_id"])
        now = time.time()
        conn.execute(
            """UPDATE social_exchanges SET recipient_handle = ?, status = 'accepted',
               recipient_consented_at = ?, updated_at = ? WHERE id = ?""",
            (handle, now, now, exchange_id),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM social_exchanges WHERE id = ?",
                           (exchange_id,)).fetchone()
        return {"ok": True, "exchange": _exchange_view(row, user["id"]),
                "message": "You both agreed — handles are now visible to each other."}
    finally:
        conn.close()


@router.post("/exchanges/{exchange_id}/decline")
def decline_exchange(exchange_id: int,
                     authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        row = _exchange_or_404(conn, exchange_id, user["id"])
        if row["status"] != "pending" or row["recipient_id"] != user["id"]:
            raise HTTPException(409, "This exchange cannot be declined.")
        now = time.time()
        # Nothing is shared; erase the offered handle, keep consent metadata.
        conn.execute(
            """UPDATE social_exchanges SET status = 'declined',
               requester_handle = NULL, recipient_handle = NULL,
               updated_at = ? WHERE id = ?""",
            (now, exchange_id),
        )
        conn.commit()
        return {"ok": True, "message": "Declined. Nothing was shared."}
    finally:
        conn.close()


@router.post("/exchanges/{exchange_id}/revoke")
def revoke_exchange(exchange_id: int,
                    authorization: str | None = Header(default=None)):
    user = _current_user(authorization)
    conn = _db()
    try:
        row = _exchange_or_404(conn, exchange_id, user["id"])
        if row["status"] not in ("accepted", "pending"):
            raise HTTPException(409, "This exchange is already closed.")
        now = time.time()
        conn.execute(
            """UPDATE social_exchanges SET status = 'revoked',
               requester_handle = NULL, recipient_handle = NULL,
               updated_at = ? WHERE id = ?""",
            (now, exchange_id),
        )
        conn.commit()
        return {"ok": True,
                "message": "Exchange revoked. Handles are hidden again on Wersely "
                           "(the other person may have already seen or saved yours)."}
    finally:
        conn.close()
