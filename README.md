# Wersely — Your Documents. Perfectly Handled.

A premium, privacy-first, all-in-one PDF workspace. Original brand and UI, React + TypeScript frontend, Python FastAPI
backend, real PDF processing — no mock tools, no fake conversions, no forced
account, no forced watermark.

## Quick start (Docker — recommended)

```bash
docker compose up --build
# open http://localhost:8000
```

The Docker image includes LibreOffice (Word/Excel/PowerPoint → PDF),
Tesseract and OCRmyPDF (OCR), and serves the built frontend + API from one
service.

## Deploy on Render (free plan, like PulseBreak)

1. Create a new GitHub repository (e.g. `wersely-pdf`) and upload **all files
   from this folder**, keeping the folder structure (`frontend/`, `backend/`,
   `Dockerfile`, `render.yaml`, …). Easiest: unzip, then in GitHub use
   *Add file → Upload files* and drag the whole contents in — or use git:
   ```bash
   git init && git add . && git commit -m "Wersely PDF"
   git branch -M main
   git remote add origin https://github.com/<you>/wersely-pdf.git
   git push -u origin main
   ```
2. In Render: **New → Blueprint**, connect the GitHub repo. Render reads
   `render.yaml` and creates one free Docker web service (`wersely`).
   Documents are never stored. Optional Friends/Chat accounts use SQLite
   on the service disk (see the ephemeral-disk caveat below).
3. Click **Apply / Deploy**. The first build takes several minutes
   (LibreOffice is large).
4. Open your `https://wersely.onrender.com` URL (name may vary) and test
   Merge + Compress with a real PDF.

**Free-plan honesty:** the service sleeps when idle (first visit can take
~1 minute to wake), has limited RAM/CPU (large files and OCR will be slow),
and the Docker image is big because of LibreOffice. If the build fails on
the free plan due to image size/memory, options are: upgrade the instance,
or remove LibreOffice from the `Dockerfile` (Office→PDF then returns a clear
"engine not installed" message; every other tool keeps working).

## Local development (without Docker)

Backend:
```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```
Frontend (separate terminal; Vite proxies `/api` to port 8000):
```bash
cd frontend
npm install
npm run dev
```

## Tests

```bash
pip install httpx   # test-only
python tests/test_api.py      # 45 PDF-tool checks
python tests/test_social.py   # social/profile/safety checks (228)
node tests/test_stickers.mjs  # gender-wise character pools (47)
```
Generates sample PDFs/images/Office files and exercises every endpoint,
including invalid files, wrong passwords and one-time download tokens.
Social tests cover auth + terms acceptance, friend-request flow,
chat-only-after-accept, 24-hour disappearing messages (expiry, purge, preview clearing, GIF expiry, report-metadata survival), offensive/personal-data/illegal messages blocked
pre-delivery + strikes/mute, innocent numbers passing, self-harm support,
child-safety zero tolerance, consent-based social exchange
(accept/decline/revoke/cooldown), block/report, sending 105 messages
to prove there is no daily cap, bio filtering, open-to-friends toggle,
People-directory discovery/exclusions, rank display toggle, region never exposed publicly, permanent username, and full account deletion (wrong-password/confirmation refusal, cascade across every table, sessions dead, username reusable, other users unaffected).

## Feature matrix (honest)

| Tool | Status | Engine / notes |
|---|---|---|
| Merge (drag-to-reorder cards), Split, Extract, Remove, Organize, Rotate, Page Numbers | ✅ Working | PyMuPDF |
| Compress (low / recommended / extreme, batch) | ✅ Working | Image downscale + JPEG recompression + garbage/deflate; real before/after sizes; never returns a larger file |
| JPG/PNG → PDF, PDF → JPG/PNG | ✅ Working | PyMuPDF + Pillow, ZIP for multi-page |
| Word/Excel/PowerPoint → PDF | ✅ Working **with LibreOffice** | Headless `soffice`; clear 503 if not installed. Included in Docker image |
| PDF → Word/Excel/PowerPoint | ⚠️ Text-based extraction | python-docx/openpyxl/python-pptx. Words + page breaks preserved; **layout/styling/tables are not** reproduced. Labelled in the UI |
| Add text, Add image/signature, Highlight, Watermark, Background, Crop | ✅ Working | PyMuPDF. Position-based (points), not a visual drag editor yet |
| Protect (AES-256), Unlock, Redact (true removal), Security check | ✅ Working | PyMuPDF / pypdf |
| Repair, Compare (text diff), Metadata view/edit, File info | ✅ Working | PyMuPDF |
| OCR | ✅ Working **with OCRmyPDF + Tesseract** | Included in Docker image; clear 503 otherwise |
| Wersely Social (optional free profile) | ✅ Working | No-email profile with optional bio, open-to-add-friends toggle + People directory, friend requests, chat only after accept, **unlimited messages/day**, **messages disappear after 24 hours** (deleted from the live DB 24h after sending, for both people; report/moderation metadata kept without message text), server-side safety blocks offensive/personal-data/illegal messages pre-delivery + strikes/mute, consent-based social-handle exchange, text + built-in original GIF picker only (no attachments), **live group chat** (create name+emoji, add accepted friends, owner/admin remove/roles, leave/delete, text+emoji+GIF only, same moderation/personal-data blocking, reactions, popups, unread counts, 24h auto-delete, individual report/block), **full emoji picker** (1923 bundled Unicode emojis, categories/search/recent/skin tones, big animated emoji-only messages), **animated DP characters** (rarity bob/blink/sparkle/wave/glow, settings toggle, reduced-motion respected), **audio-only WebRTC voice calls between accepted friends (live now; video calls coming soon — concept preview only)** (peer-to-peer, signaling-only server, never recorded/monitored, 45s ring expiry, blocked users cannot call), message-arrival toasts on any page (optional sound/browser notifications, hide-preview toggle), **message reactions** (one per user, expire with the 24h message), **listen together** (friends-only synced original WebAudio generated tracks, host controls, no copyrighted music/links, in-memory sessions), **gamification** (daily streak, fun-only coins, badges, server-authoritative daily spin, cosmetic coin shop; guest local fallback), **daily hard puzzle** (1000 original programmatically generated questions, deterministic daily, timed, once/day, coins + daily/all-time leaderboards), **anonymous compliments** (one per friend/day, bank + filtered custom, sender hidden but stored server-side), **anonymous question box** (opt-in, asker hidden from owner but stored server-side, moderation, public answers, report/block-asker), **confessions wall** (anonymous publicly, author stored server-side, 24h auto-delete, reactions, report/hide-at-3, delete own), **team workspaces** (create/invite by username/accept, owner/admin/member roles, member list + activity counts, filtered announcements, leave/remove/delete; **no shared document storage**), block/report, permanent self-service account deletion (password + confirmation, full cascade, username reusable) + reset-this-device. SQLite storage |
| Reviews (homepage) | ✅ Working | Signed-in users leave **one** 1–5 star review (editable/deletable, moderation-filtered, rate-limited); public list + average/count/distribution from live DB rows; helpful votes (toggle, never own), report → 3 reports hide pending owner review; **no seeded/fake reviews** (honest empty state, average `null` at count 0); schema.org `AggregateRating` on the homepage only when real reviews exist |
| Subscriptions, payments | ✅ Razorpay-ready | Premium ₹149 / Ultra ₹399 per 30 days, login-first, one-time purchase (no auto-debit); checkout honestly shows coming-soon/test-mode until owner adds Razorpay keys — **no fake checkout** (see Premium section) |
| Visual page-thumbnail organizer / PDF.js preview | 🚧 Later phase | Organize currently uses page-order input with file reordering in the upload list |

## Privacy & security

- No account required for PDF tools; no permanent document storage.
- Social accounts are optional (terms acceptance recorded with version).
  Passwords are PBKDF2-hashed, sessions are hashed tokens, chat is
  friends-only, and offensive content, personal data (phone numbers in any
  regional format incl. spelled-out digits, emails, off-platform handles,
  bank/card/OTP details, government IDs, precise addresses) and illegal
  solicitation are blocked on the server before delivery — blocked text is
  never stored. **Messages disappear after 24 hours:** every text/GIF
  message is deleted from the live database 24 hours after it was sent, for
  both people (lazy purge on social activity/startup plus an hourly
  in-process cleanup; expired messages are filtered from chat lists and
  conversation previews even before purge). Friends/accounts and consent
  exchanges remain; report/moderation metadata (who/when/category/strikes)
  is kept without the deleted message text (`reports.message_id` is cleared
  on purge). Screenshots and host backups/snapshots (if enabled, until
  provider rotation) cannot be recalled. **Screenshot shield
  (best-effort):** chat blanks on tab/window focus loss and print,
  PrintScreen blanks it and attempts clipboard clear, selection/copy/
  context-menu/long-press is locked in the message list (input stays
  usable), printing blanks chat, and a faint repeating watermark shows
  the viewer's username + date. Honest limit: a web page cannot
  guarantee a blank OS screenshot — a browser cannot fully block
  screenshots and the other person could photograph the screen; copy
  in chat/Rules/Privacy and `GET /api/social/rules`
  (`screenshot_protection`) says so. Chats are checked server-side
  before delivery, so they are not end-to-end encrypted. Automated
  filtering is not perfect; block/report included — report harmful messages
  before they expire.
  Social handles move only via consent-based Exchange socials (both accept,
  consent record stored, revocable, decline cooldown).
- **Voice calls:** WebRTC audio-only, peer-to-peer, accepted friends
  only. The server relays signaling (SDP/ICE) after auth + friendship +
  block checks on every step, holds it **in memory only**, and erases it
  when the call ends/declines or ringing expires (45s default,
  `SOCIAL_CALL_RING_SECONDS`). Audio is **never recorded, monitored,
  transcribed or stored**, and no call history is kept. Call starts are
  rate-limited (`SOCIAL_CALLS_PER_10_MINUTES`, default 6) and one active
  call per user is enforced (busy otherwise); blocking ends any live
  call. Public STUN is the default; **some strict NAT/firewall networks
  need a TURN relay** — set `TURN_URLS`/`TURN_USERNAME`/`TURN_CREDENTIAL`
  (your own coturn or a TURN provider; prefer short-lived credentials —
  they are sent to signed-in browsers so they can connect). With TURN,
  encrypted media may relay through it; it cannot listen in. Microphone
  permission is requested by the browser only on call start/accept
  (`Permissions-Policy: microphone=(self)`, camera stays off). Signaling
  is in-memory, so run **one server process** (the shipped Docker/Render
  setup) or add sticky sessions/shared signaling before scaling out.
- **Message alerts:** signed-in users get an in-app toast on any page
  when a friend messages them (sender DP/name + short preview, tap opens
  that chat, auto-dismiss, max 3 stacked; never for own messages or the
  open chat). Optional gentle sound and opt-in browser Notifications
  (Friends profile settings; only while a Wersely tab is open — there is
  no push server), plus a hide-preview privacy toggle. Preferences live
  only in the browser.
- **Socialising responsibility:** Wersely provides safety tools
  (friends-only chat, server-side blocking, consent-based exchange,
  block/report) but **cannot guarantee** the identity, behaviour or safety
  of any user, on or off Wersely, and does not verify identity. Users are
  responsible for their own actions and decisions when socialising — who
  they accept, what they share, whether they exchange handles, and any
  off-platform contact. Never share phone numbers, passwords, OTPs, money
  or home address; block and report if anything feels wrong. This
  disclaimer appears on the Friends page, in the consent-exchange popup,
  Terms, Privacy, Community Rules, FAQ, and `GET /api/social/rules`
  (`socialising_responsibility` field).
- **Delete account & all data:** profile → “Delete my account & all data”
  (password re-entry + explicit confirmation popup; wrong-password attempts
  throttled) permanently cascade-deletes the account, sessions, bio/DP,
  friends/requests, blocks, messages sent/received, consent exchanges,
  reports involving the account and moderation strikes from the live
  database, clears this browser’s local profile/stickers/wallpaper/recent
  tools, and frees the username — returning means a brand-new one-time
  setup and social profile. Honest limit: copies outside the app (host
  backups/snapshots if enabled, until provider rotation; screenshots or
  handles already exchanged) cannot be recalled. “Reset this device”
  clears only local browser data and signs out; the account stays.
- Each job runs in a private temporary directory, deleted after download,
  expiry, or failure.
- Downloads use one-time, expiring tokens (default 10 minutes).
- Upload validation: extension allow-list, magic-byte signature check,
  size limit (`MAX_UPLOAD_MB`, default 25), path-traversal-proof filenames.
- In-memory rate limiting (`RATE_LIMIT_PER_MINUTE`, default 60/IP) plus
  social login throttling and chat anti-spam burst cap; subprocess timeouts
  for LibreOffice/OCR; structured JSON errors.
- Security headers on every response (CSP, `nosniff`, frame/referrer/
  permissions policies, COOP, HSTS behind HTTPS, `no-store` on API),
  same-origin CORS by default, API docs off unless `ENABLE_API_DOCS=1`.
  Passwords PBKDF2-hashed (200k iterations), session/download tokens
  hashed or one-time. No secrets in the repo — see `.env.example`.
  These measures reduce risk; no system can honestly guarantee absolute
  security.
- Documents are never used for training.

## Configuration (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `MAX_UPLOAD_MB` | `25` | Per-file upload limit |
| `RATE_LIMIT_PER_MINUTE` | `60` | API requests per IP per minute |
| `DOWNLOAD_TTL_SECONDS` | `600` | One-time download link lifetime |
| `SUBPROCESS_TIMEOUT_SECONDS` | `90` | LibreOffice/OCR timeout |
| `CORS_ORIGINS` | _(same-origin only)_ | Comma-separated allowed origins if frontend is hosted separately |
| `ENABLE_API_DOCS` | _(off)_ | Set `1` locally to expose `/docs` |
| `STATIC_DIR` | _(unset)_ | Built frontend directory (set in Docker) |
| `PORT` | `8000` | Listen port (Render sets this) |
| `WERSELY_DB_PATH` | `data/wersely.db` | SQLite file for social accounts/chat |
| `SOCIAL_BURST_PER_MINUTE` | `30` | Anti-spam burst cap per user (messages are otherwise **unlimited per day**) |
| `SOCIAL_MESSAGE_CLEANUP_SECONDS` | `3600` | How often the in-process cleanup purges messages older than 24 hours (`0` disables the timer; lazy purge on social activity/startup still applies) |
| `SOCIAL_SESSION_DAYS` | `30` | Social session lifetime |
| `SOCIAL_SEVERE_MUTE_DAYS` | `30` | Immediate mute for child-safety violations |
| `SOCIAL_EXCHANGE_COOLDOWN_HOURS` | `24` | Wait before re-requesting a declined/revoked social exchange |
| `STUN_URLS` | Google public STUN | Comma-separated STUN servers for voice calls |
| `TURN_URLS` / `TURN_USERNAME` / `TURN_CREDENTIAL` | _(unset)_ | Optional TURN relay for strict-NAT voice calls (see Privacy & security) |
| `SOCIAL_CALL_RING_SECONDS` | `45` | Voice-call ringing timeout |
| `SOCIAL_CALLS_PER_10_MINUTES` | `6` | Voice-call start rate limit per user |

## Project structure

```
frontend/          React + TypeScript + Vite + Tailwind (tool registry drives every tool UI)
backend/app/       FastAPI API — main.py (PDF tools) + social.py (friends/chat/moderation)
tests/             test_api.py (PDF tools) + test_social.py (social/moderation)
Dockerfile         Single-service image (frontend build + API + LibreOffice + Tesseract)
docker-compose.yml Local run (+ optional Nginx profile)
nginx.conf         Reverse-proxy config for self-hosting
render.yaml        Render Blueprint (free plan)
```

Made with ❤️

- **Merge / JPG→PDF / PNG→PDF:** drag file cards to set the order (mouse, touch, or keyboard) — badge 1 goes first, and the output follows your arranged order exactly.
- **Hero:** real WebGL ink-flow shader (pauses off-screen, static frame under `prefers-reduced-motion`, CSS fallback without WebGL).
- **Personal greeting:** choose your username once (free, no account — saved only in your browser; 🔒 permanent afterwards, settings show it locked). Every visit greets you by name with an animated emoji, a time-aware "Good morning/afternoon/evening", and one message per day from a library of **1,000 unique greetings**.
- **Mood picker:** pick today's mood (Happy, Excited, Calm, Focused, Sleepy, Stressed) — the greeting, emoji and accent colour adapt, and it is remembered for the day.
- **Anime characters & ranks:** every **2 completed merge downloads** earns the next full original anime character (art, name, rarity Common → Legendary, personality line; no copyrighted characters) with a prominent reveal celebration. Rewards are **gender-wise**: distinct Sakura 🌸 (Female), Nebula 🌌 (Male) and Meadow 🌿 (Non-binary / Prefer not to say / unchosen) pools of 9 characters each. Changing gender switches future rewards to the new pool; already-earned characters are kept forever in the gallery, and any unlocked character can be your DP. Ranks climb from Page Rookie 🌱 to Legend of Pages 👑; the homepage rank card is a small catchy chip that expands to collection progress.
- **Optional gender:** Female / Male / Non-binary / Prefer not to say — never required, changeable, stored only if chosen, private (never shown to others; only your DP shows). It selects your character reward pool and starter DP; a manually chosen DP is never overridden.
- **Compact, asked-once setup:** first visit asks username/gender/mood/vibe/social-open once (region auto-detected silently, manual override only in settings, never shown on rookie/profile/People/friends cards) (skipping counts), then collapses to a compact profile chip and is never asked again; everything except the permanent username stays editable via the settings gear / Social profile. Sections are organised compactly on phone and desktop.
- **Meme of the day:** one of **2,000 original corporate/Gen-Z meme messages** (meetings, deadlines, `final_FINAL_v7.pdf`, printers, Mondays) — deterministic by date, with Shuffle + Copy.
- **Vibe toggle:** 💼 Corporate (default, warm editorial) or ✨ Gen Z (playful violet accents, bouncier motion, slang-light copy) — persisted in your browser, no layout changes.
- **Typography:** warm editorial serif display (Newsreader) + humanist sans (Source Sans 3) on warm paper/ink — open fonts only (SIL OFL).
- **Smooth everywhere:** responsive 320px → ultrawide, iOS Safari safe-areas + `100dvh` + 16px inputs (no focus zoom), Android/Windows friendly, 44px tap targets, transform/opacity animations, WebGL quality scaling on phones (DPR cap, fewer shader octaves, 30fps cap, off-screen pause), code-split hero/collection.

## Festivals, themes & friends

- **Festival greetings 2026–2036:** fixed + computed festivals (Thanksgiving
  4th Thu Nov, day after Thanksgiving, US Labor Day 1st Mon Sep, India Labour
  Day 1 May, Christmas, New Year, Easter/Good Friday, Mother's/Father's Day…)
  plus table dates for Diwali, Holi, Eid al-Fitr/Adha, Raksha Bandhan,
  Janmashtami, Ganesh Chaturthi, Navratri/Dussehra and Lunar New Year
  (lunar dates labelled approximate — moon sighting may shift ±1–2 days).
  Region auto-detects from timezone/locale (India, US, UK, UAE, Canada,
  Australia, Europe, Asia, Africa, Latin America, Global), used silently
  for greetings and never displayed; manual override only in homepage
  settings. Festival days show one short happy line — “Happy Diwali, {name}! 🪔”
  — plus the next 3 upcoming festivals. Greetings stay short; the meme card
  is a subtle “Need a smile?” that only opens when tapped.
- **Background Studio (🎨 Wallpaper):** only two built-in themes —
  **Aurora** (default; flowing WebGL aurora ribbons) and **Ink Flow**
  (domain-warped ink contours) — both procedural, zero copyrighted art.
  Or upload your own wallpaper (resized/compressed, stored only in your
  browser; only add wallpapers you have rights to use), with
  intensity/blur/readability-dim controls and an optional floating
  original anime mascot. Saved choices from removed presets migrate to
  Aurora automatically. Choices persist in localStorage; DPR is capped,
  animation pauses when the tab is hidden, and `prefers-reduced-motion`
  gets a static frame.
- **Wersely Social:** create an optional **free profile** (username +
  password only — no email, no lengthy signup; Community Rules/Terms
  checkbox required, version recorded). **The username is selected once
  and permanent** — there is no username-change endpoint (`PATCH /me`
  rejects a different username), reserved names (admin/Wersely/support…)
  and look-alikes differing only by punctuation (`alice` vs `a.lice`) are
  refused at creation to prevent impersonation confusion, and the create
  form says "Choose carefully — username can't be changed". If the
  homepage one-time setup already picked a username/gender/open-to-friends,
  Social reuses them without asking again. All other profile info
  (gender/mood/vibe/bio/open-to-friends/DP) is asked once at setup/creation
  and afterwards edited only via settings/profile. add an optional bio (160 chars,
  safety-filtered: no phone/email/links/handles), choose **open to add
  friends** (discoverable in the People directory + can receive requests;
  off = hidden from directory/search and new requests politely blocked,
  existing friends/chat unaffected) plus a rank display toggle. Region is
  auto-detected, silent, and never shown on profiles/People/friends/chat.
  Discover people, send/accept friend requests, then chat with **unlimited
  messages per day** (only a per-minute anti-spam burst cap).
  **Messages disappear after 24 hours** — deleted from the live database
  24 hours after sending, for both people; friends/accounts remain and
  report/moderation metadata is kept without the deleted text.
  **No attachments in chat** — no files, images, videos, documents, voice notes, outside GIF/media links, data URLs or pasted file data; the only visual messages are GIFs from the built-in picker (original Wersely animated assets in `backend/app/gifs.py`, catalog ids validated server-side, no external GIF service). Server-side
  safety blocks before delivery: offensive content (incl. leetspeak/spaced/
  repeated-letter evasions), **personal data** (phone numbers in IN/US/UK/
  UAE and other formats incl. spelled-out digits, emails, WhatsApp/Telegram/
  social handles in free text, bank/card/UPI/OTP/PIN/password details,
  Aadhaar/PAN/SSN-style IDs, precise addresses — innocent dates/prices/page
  counts pass), and **illegal solicitation** (drugs, weapons, fraud, hacking,
  fake documents, gambling promotion, extremist praise). 3 strikes =
  temporary mute (1h → 24h → 7d). Sexual content involving minors is zero
  tolerance: immediate long mute + auto-flagged report. Self-harm messages
  are blocked with supportive helpline resources and no strike.
- **Exchange socials (consent-based):** in chat, pick a platform
  (Instagram/X/YouTube/LinkedIn/Facebook/Snapchat/Discord/GitHub —
  phone-linked messengers excluded) and enter your handle; the other person
  gets a consent popup with safety warnings and Terms. Handles are revealed
  only after **both** accept (consent record: both user ids, timestamps,
  terms version). Decline shares nothing and erases the offered handle;
  either side can revoke/hide later; a cooldown prevents re-request spam.
  Phone numbers in the handle field are rejected. The popup states
  Wersely cannot guarantee the other person's identity, behaviour or
  safety on or off the platform, and that exchanging handles / any
  off-platform contact is each user's own decision and responsibility.
- **⚠️ Social storage caveat:** accounts/friends/chat live in SQLite
  (`WERSELY_DB_PATH`). With Docker Compose they persist in a named volume.
  On Render's **free plan the disk is ephemeral** — social data resets on
  redeploy/restart. For permanent social data attach a Render persistent
  disk (paid) or port the plain-SQL schema in `backend/app/social.py` to
  Postgres. PDF tools are unaffected either way.
- **Friends & Chat is live now** in this deployed edition (not coming soon):
  free Social profiles, friend requests, unlimited friends-only chat with
  24-hour disappearing messages. The **Coming soon** page (`#/coming-soon`,
  teaser on the homepage) marks Friends & Chat "Live now" and lists only the
  genuine future roadmap. The Coming Soon page shows **animated concept
  previews** (original CSS mockup loops, labelled "Concept preview" — no
  external/copyrighted video) for video calls (coming soon, not live),
  stories and the PDF scanner, plus **Notify me** interest buttons with live counts
  (`GET/POST /api/social/coming-soon/interest`; signed-in users counted by
  account, guests by a hashed device id). Team workspaces, group chat and
  voice calls are live now and no longer listed as coming soon; video
  calls remain coming soon/concept only.

## Gamification, puzzle, anonymous features, teams, confessions

- **Streaks/coins/badges/spin** (`/api/social/game/*`): server-stored per
  account; merges/tools/check-ins earn capped coins, streaks use the
  client's local day, badges include First Merge, Night Owl, Helper and
  Social Star. The daily spin prize is chosen **on the server** once per
  local day. Coins are fun-only (no cash value, never sold/transferred)
  and unlock cosmetic accents/DP frame/character token. Guests keep a
  labelled local-only fallback in localStorage (does not sync).
- **Daily hard puzzle** (`/api/social/puzzle/*`): bank of **1000 unique
  original questions generated programmatically** (math, sequences,
  logic, patterns; answers computed — no copied quiz content), one
  deterministic puzzle per day, timer from first fetch, one server-checked
  attempt per day, coins + points, streak integration, daily + all-time
  leaderboards.
- **Listen together** (`/api/social/listen/*`): accepted friends only;
  host invites/controls play-pause-track, guest joins; both browsers
  generate the same original track locally with WebAudio and sync
  approximately by polling server timestamps. No copyrighted music, no
  external links, sessions in memory only, blocking ends a session.
- **Anonymous compliments / question box / confessions:** identity is
  hidden from receivers/owners/public, but the sender/asker/author
  account id is **stored server-side for abuse handling** — stated in UI,
  rules, terms and privacy. Same moderation filter as chat, rate limits,
  report + block paths; confessions auto-delete after 24 hours and hide
  after 3 distinct reports pending owner review via the reports queue.
- **Teams** (`/api/social/teams/*`): create (max 5 owned), invite by
  username, accept/decline, owner/admin/member roles, member activity
  (merges/tools/streaks from gamification), filtered announcements,
  activity events, remove/leave/delete. **No shared document storage** —
  PDFs are never stored or shared in teams.
- **Reactions:** one emoji per user per message (change/remove), counts +
  who reacted (with animated DP mini-avatars), synced by chat polling,
  deleted with the 24h message. Works in 1:1 and group chat.
- **Group chat** (`/api/social/groups/*`): create (name+emoji, max 50
  members, max 20 owned), add accepted friends only, owner/admin
  remove, owner sets admin/member roles, leave (ownership transfers)
  /owner delete, members list, text + built-in GIFs only, identical
  moderation/personal-data blocking + strikes as 1:1, reactions,
  message popups via `/api/social/conversations` `groups`, unread
  counts (read markers), 24h auto-delete of messages+reactions,
  individual report (`group_message_id`, metadata cleared on expiry)
  and block (blocked sender's group messages hidden from blocker).
  Account deletion cascades/transfers group ownership.
- **Emoji package:** `frontend/src/emojiData.ts` bundles 1923 Unicode
  emojis (characters + CLDR names + groups from Unicode emoji-test
  data; no copyrighted emoji image packs — device emoji font renders
  them). Picker: smileys/people/animals/food/activities/travel/
  objects/symbols/flags, search by name, recent, skin tones, insert
  at cursor (1:1 + group); emoji-only messages (≤3) render big and
  animated, emoji in text animate live. Data lazy-loads on picker open.
- **Animated DP:** earned character DPs bob/blink everywhere (profile,
  chat header/messages, friends, people, groups, reactions, popups,
  calls); Rare +sparkles, Epic +accessory wave, Legendary +glow.
  CSS transform/opacity only, `prefers-reduced-motion` respected,
  settings toggle (Friends profile + homepage profile settings,
  device-local `wersely-animated-dp`).

## Chat safety & admin (owner guide)

- **Community Rules / Terms / Privacy** have dedicated pages (`#/rules`,
  `#/terms`, `#/privacy`), also live in the Friends page and at
  `GET /api/social/rules` (plain language, terms version recorded at signup
  and at each social exchange). They reduce risk and set clear expectations;
  they do **not** make the platform legally bulletproof. **Get a lawyer to
  review them before a public launch**, especially for your country/region,
  child-safety reporting duties, data-protection law, and age limits
  (UI states 13+ or local minimum, whichever is higher).
- **Disappearing messages:** messages are deleted from the live DB 24
  hours after sending (both sides; previews clear). Cleanup runs hourly
  in-process and lazily whenever the social DB is opened, so a sleeping
  free-plan service purges on wake and expired rows are never shown.
  Report rows keep who/when/reason with `message_id` cleared on purge —
  review/report harmful content before it expires.
- **Voice calls:** not recorded/monitored and no call history, so you
  cannot review what was said — block/report is the remedy, and the copy
  says so. Configure TURN (above) if users on strict networks report
  calls failing to connect; test with two real accounts on different
  networks after deploying.
- **Screenshot shield:** best-effort only (focus-loss/print blanking,
  PrintScreen blank + clipboard-clear attempt, copy lock, viewer
  watermark). It cannot guarantee a blank OS screenshot and cannot
  stop a photo of the screen — never promise users otherwise.
- **Reviewing reports:** reports and auto-flags are rows in SQLite:
  ```bash
  sqlite3 data/wersely.db "SELECT r.id, r.reason, r.created_at,
    reporter.username, reported.username FROM reports r
    JOIN users reporter ON reporter.id = r.reporter_id
    JOIN users reported ON reported.id = r.reported_id
    ORDER BY r.id DESC LIMIT 50;"
  sqlite3 data/wersely.db "SELECT category, COUNT(*) FROM moderation_log
    GROUP BY category;"   # blocked categories only; blocked text is not stored
  ```
- **Mute/ban manually:** set `muted_until` to a future Unix timestamp
  (far future = effective ban), e.g.
  `UPDATE users SET muted_until = strftime('%s','now') + 2592000 WHERE username = 'name';`
  Users delete their own accounts in-app (profile → Delete my account &
  all data; password + confirmation; full cascade incl. sessions,
  friendships, blocks, messages, exchanges, reports, moderation log;
  username freed). For owner-initiated removal, delete in the same order:
  reports, moderation_log, social_exchanges, messages, blocks,
  friendships, sessions, then the `users` row — or ask the user to use the
  in-app flow. Remember host backups/snapshots (if enabled) may retain
  copies until rotation; the Privacy note discloses this.
- **Persistence:** use a persistent disk or port the plain-SQL schema to
  Postgres before relying on social data (Render free disk is ephemeral).
- **Honest limits:** keyword/pattern filtering cannot catch everything,
  coded language, images, or off-platform behaviour, and can occasionally
  block innocent messages (e.g. a long order number). It is a safety layer,
  not a compliance guarantee. Keep block/report prominent, review reports,
  and act on them. The socialising-responsibility disclaimer (no guarantee
  of any user's identity/behaviour/safety on or off platform; users are
  responsible for their own socialising decisions) is shown across the
  Friends page, consent popup, Terms/Privacy/Rules/FAQ and the rules API —
  it sets expectations but does not remove owner duties (moderation,
  report handling, child-safety and data-protection obligations).

## Live emoji, celebrations & differentiators

- **Every emoji is live:** tasteful bounce/wave/pulse/float animations across
  greetings, mood, festivals, memes, stickers, ranks, coming-soon and
  differentiator cards — all disabled under `prefers-reduced-motion`.
- **Celebration popup:** completing **any** tool (success + download; result
  tools celebrate on success) shows a big animated emoji, confetti and a
  short happy line, auto-dismissing with a close button. Merge completions
  integrate sticker unlocks/rank-ups into the same popup.
- **Multi-page structure (same tab, hash routing):** `#/` compact homepage
  (Aurora hero, short greeting, drop zone, popular tools, What Wersely
  offers, **Why Wersely is different**, paid plans, **real user reviews**,
  coming-soon teaser, FAQ), `#/tools` searchable
  categorized directory with category filters, `#/tool/<id>` a page per
  tool, `#/characters`, `#/friends`, `#/pricing`, `#/about` (what Wersely
  actually offers + differentiators, honest claims), `#/coming-soon`,
  `#/terms`, `#/privacy`, `#/rules`. Sticky nav with active states and a
  mobile menu, breadcrumbs/back links, per-page titles, scroll restoration
  on back/forward, and legacy anchors (`#tools`, `#collection`, …) redirect
  to the new pages. Routing is smoke-tested by `tests/test_routing.mjs`.


## Copyright & originality

All built-in Wersely content is original (brand/logo, UI copy, anime
characters/stickers, Aurora/Ink Flow WebGL themes, GIF catalog, greeting and
meme libraries, festival data). No copyrighted characters, artwork,
photos, music or third-party GIFs are bundled; emoji render from the
user's own device. Open-source libraries/fonts and their licences are
listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) — note in
particular that **PyMuPDF is AGPL-3.0-or-later** (or commercially
licensed), which can impose source-offer obligations when running it as
a network service; comply, buy a licence, or swap the engine, and get
legal advice before a public commercial launch.

Users must only upload content they have the rights to use; uploads stay
theirs and are their responsibility.

**Copyright / DMCA contact (placeholder — replace before launch):**
`copyright@your-domain.example`. Publish a monitored contact on the
website, review takedown requests (work, exact location, requester
details, good-faith statement), and remove infringing material where
appropriate. This reduces risk; it is not a legal guarantee of zero risk.


## Premium / Ultra (Razorpay)

- Homepage + Pricing show a Free/Premium/Ultra comparison. Tiers:
  Premium ₹149/30 days, Ultra ₹399/30 days (env `PREMIUM_PRICE_INR` /
  `ULTRA_PRICE_INR`, `PREMIUM_DAYS=30`). A free Wersely login is required
  first — create a username, sign in, then choose a plan so it attaches
  to that account; guests cannot buy. One-time monthly purchase, no
  auto-debit mandate; cancel = stop renewal, access to expiry.
- Owner setup: set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`,
  `RAZORPAY_WEBHOOK_SECRET` in host env only (never commit). Start with
  test keys (`rzp_test_…`): Pricing page shows a test-mode banner and
  Razorpay test UPI/cards move no real money. Switch to live keys after
  KYC/activation on Razorpay.
- Webhook: in Razorpay Dashboard → Settings → Webhooks, URL
  `https://<your-domain>/api/social/billing/webhook`, events
  `payment.captured`, `payment.failed`, `refund.created`; secret must
  match `RAZORPAY_WEBHOOK_SECRET`. Signatures verified (checkout +
  webhook HMAC-SHA256); duplicate webhook events ignored.
- Without keys, checkout is **coming soon / not yet live**: Home and
  Pricing say so, plan CTAs send guests to create a free login first,
  signed-in checkout buttons stay disabled, and the order endpoint
  returns an honest 503 — no fake checkout and no payment taken.
  Test keys show test mode (no real money); only live keys make
  `checkout_live` true in `/api/social/billing/plans`.
- Benefits: verified badge, premium/golden animated DP frame, 2x
  activity coins, bigger group (100 members/40 owned) and team (10)
  limits. Receipts/invoice records on the Pricing page.
- Refund/cancel policy is on Pricing + Terms. Owner must add a real
  support contact for payment issues before taking live payments, and
  confirm GST/invoice obligations for digital services in India.


## Reviews, differentiation & marketing

- **Brand:** Wersely — *Your Documents. Perfectly Handled.* Logo,
  tagline and the footer **Made with ❤️** are identical on every page;
  no personal-name branding anywhere.
- **Why Wersely is different** (homepage + `#/about`): PDF tools that
  really work **plus** friends/group chat/live voice calls, original
  anime characters + gamification (streaks/coins/daily puzzle),
  24-hour privacy (temporary documents, one-time downloads,
  disappearing messages), safety blocking before delivery, and honest
  Free/Premium/Ultra pricing.
- **Reviews API:** `GET /api/social/reviews` (public list, average,
  count, distribution, `my_review` when signed in),
  `POST /api/social/reviews` (signed-in, one per user, upsert/edit,
  moderation filter, `SOCIAL_REVIEW_SUBMISSIONS_PER_DAY` rate limit,
  default 5), `DELETE /api/social/reviews/me`,
  `POST /api/social/reviews/{id}/helpful` (toggle),
  `POST /api/social/reviews/{id}/report` (3 distinct reports hide the
  review pending owner review; reports land in the `reports` queue
  with `review_id`). Editing a hidden review does not unhide it.
  Account deletion deletes the review, votes and reports.
- **No fake reviews, ever:** nothing is seeded; with zero reviews the
  API returns `count: 0, average: null`, the homepage shows an honest
  empty state, and schema.org `AggregateRating` is emitted on `/`
  only when at least one real live review exists.
- **Marketing:** see [MARKETING.md](MARKETING.md) — positioning,
  tagline options, Instagram/Reels plan, college/office outreach,
  SEO, referral ideas, launch checklist, and the do/don't list
  (including: never fake, buy or incentivise reviews). Paid search
  guidance lives in [GOOGLE_ADS.md](GOOGLE_ADS.md).

- **Wera AI (coming soon, not live):** a small dismissible floating popup
  on the homepage (glass pill, Wersely "W" logo mark over a 3D WebGL orb —
  fresnel sphere, orbiting particles, pointer parallax; lazy/idle-started,
  ~30fps + DPR-capped on phones, static CSS orb fallback, reduced-motion
  safe, dismissal remembered in the browser, colours follow the Aurora /
  Ink Flow theme) and Coming Soon concept previews for Wera AI: Ask Wera / summary / translate / write-rewrite /
  resume / presentation maker / website builder / poster-image maker /
  study helper, with Notify-me interest (`wera-ask-pdf`, `wera-summary`, `wera-translate`,
  `wera-write`, `wera-resume`, `wera-presentation`, `wera-website`,
  `wera-poster`, `wera-study`). Wera AI is not live and does not run on documents today; documents are never
  used for training.
