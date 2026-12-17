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
TERMS_VERSION = "2026-12-18.1"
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
            ):
                if col not in cols:
                    conn.execute(ddl)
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
        conn.execute(
            "INSERT INTO reports(reporter_id, reported_id, message_id, reason, created_at)"
            " VALUES (?,?,?,?,?)",
            (user["id"], body.user_id, message_id, body.reason.strip(), time.time()),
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
        if user["muted_until"] > now:
            mins = max(1, round((user["muted_until"] - now) / 60))
            raise HTTPException(
                403,
                f"Chat is paused for about {mins} more minute(s) after repeated "
                "blocked messages. Please keep it kind when you return.",
            )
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
                    (other_id, user["id"],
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
        return {
            "ok": True,
            "with": _public_user(other, "friends"),
            "messages_per_day": "unlimited",
            "message_ttl_hours": MESSAGE_TTL_SECONDS // 3600,
            "messages": [_message_view(r) for r in rows],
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
        return {"ok": True, "me_id": user["id"], "conversations": out,
                "messages_per_day": "unlimited",
                "message_ttl_hours": MESSAGE_TTL_SECONDS // 3600}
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


# ------------------------------------------------- rules & consent exchange
COMMUNITY_RULES = {
    "terms_version": TERMS_VERSION,
    "live_now": (
        "Friends & Chat is live now in the deployed edition — it is not "
        "coming soon. Create a free Social profile, send or accept friend "
        "requests, chat with unlimited messages that disappear after "
        "24 hours, and make audio-only voice calls to accepted friends."
    ),
    "summary": (
        "Friends & Chat is live now. Wersely Social is optional and free; PDF tools never need an "
        "account. Create a profile with just a username and password (no "
        "email), add an optional bio, and choose whether you are open to "
        "add friends. Your username is chosen once and is permanent — "
        "choose carefully, it can't be changed later; everything else is "
        "asked once at setup and edited only in your profile/settings. "
        "Chat is friends-only (after a request is accepted) "
        "with unlimited messages per day, and accepted friends can make "
        "audio-only voice calls (peer-to-peer; Wersely never records or "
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
        "account and all its social data at any time from your profile "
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
    "message_alerts": (
        "When you are signed in, Wersely can show an in-app popup when "
        "a friend messages you (sender name/DP and a short preview; "
        "tap to open that chat), with an optional gentle sound and "
        "optional browser notifications while a Wersely tab is open. "
        "You can hide preview text in popups/notifications in your "
        "Friends profile settings. Alerts never show for your own "
        "messages or for the chat you already have open."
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
        "received), consent exchanges, reports involving your account and "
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
        "exchange consent records. Voice-call signaling (connection "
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
