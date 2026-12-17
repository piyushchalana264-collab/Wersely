# Wersely — Google Ads Playbook (India first)

Goal: cheap, high-intent traffic to **PDF tools** that converts to a
completed tool run (`tool_complete`), a merge (`merge`), and optionally
a free Social signup (`signup`). Advertise the tools — **not** the
anonymous social features.

## Before spending anything (checklist)

1. **Custom domain** (e.g. `wersely.in` / `wersely.com`) — ads on an
   `onrender.com` subdomain look untrustworthy, hurt Quality Score, and
   you don't own the asset. Point the domain at the service, set
   `SITE_URL=https://your-domain` in the host env.
2. **Always-on hosting** — Render free tier sleeps; a sleeping landing
   page = paid clicks bouncing. Upgrade to an always-on instance (or
   equivalent) before ads. Also attach persistent storage for social
   data if signups matter.
3. **Measurement**: create GA4 + Google Ads accounts, set `GA4_ID`
   (G-…) and `GOOGLE_ADS_ID` (AW-…) in the host env (never in git).
   The site then shows a consent banner and only loads gtag after
   consent. Import GA4 conversions into Google Ads, or add Ads
   conversion actions for `tool_complete` (primary), `merge` and
   `signup` (secondary). Verify with Tag Assistant + a real test merge.
4. **Landing URLs**: send each ad group to its tool landing page,
   e.g. `https://your-domain/tools/merge`, `/tools/compress`,
   `/tools/pdf-to-word` — server-injected title/description/OG/
   canonical per tool, sitemap at `/sitemap.xml`, `/robots.txt` live.
5. **UTMs on every ad**: `?utm_source=google&utm_medium=cpc&utm_campaign=merge-in&utm_term={keyword}`
   (first-touch UTM/gclid is stored on-device and attached to events).
6. Legal pages live and accurate: Terms, Privacy, Community Rules,
   DMCA/copyright contact filled in, PyMuPDF AGPL position resolved
   (see README). Ads reviewers do click these.

## Campaign structure (Search only to start)

- Campaigns by intent cluster, India geo, English (+ Hindi ad group
  later), Search Network only (no Display/Search partners initially),
  exact + phrase match, maximize clicks with a max-CPC cap until
  ~30 conversions, then maximize conversions.
- Ad groups (one tool each): Merge, Compress, Split, JPG→PDF,
  PDF→JPG, Word→PDF, PDF→Word, Unlock, Protect, Rotate/Organize.
- Budget test plan below; kill ad groups with spend > 3× target CPA
  and zero `tool_complete`.

## Keyword list — India, exact match (starter)

Merge: `[merge pdf]`, `[merge pdf online]`, `[merge pdf files]`,
`[combine pdf]`, `[pdf merger]`, `[merge pdf free]`,
`[join pdf files online]`, `[pdf combine online free]`
Compress: `[compress pdf]`, `[compress pdf online]`,
`[reduce pdf size]`, `[pdf size reducer]`, `[compress pdf to 200kb]`,
`[compress pdf to 100kb]`, `[compress pdf for form filling]`
(govt-form size limits are huge intent in India — landing copy must
match: show actual output size, never promise an exact KB).
Split: `[split pdf]`, `[split pdf online]`, `[pdf splitter]`,
`[extract pages from pdf]`, `[remove pages from pdf]`
Convert: `[jpg to pdf]`, `[image to pdf]`, `[png to pdf]`,
`[pdf to jpg]`, `[word to pdf]`, `[doc to pdf]`, `[excel to pdf]`,
`[ppt to pdf]`, `[pdf to word]`, `[pdf to excel]`
Security/edit: `[unlock pdf]`, `[remove pdf password]`,
`[protect pdf with password]`, `[rotate pdf]`, `[add page numbers to pdf]`,
`[watermark pdf]`, `[ocr pdf online]`
Brand (cheap, always on): `[wersely]`, `[wersely pdf]`
Phrase-match expansion only after exact proves CPA; add Hindi
transliterations later (`[pdf merge kaise kare]`-style informational
terms convert poorly — keep exact tool-intent only).

## Ad copy variants (responsive search ads)

Headlines (≤30 chars): "Merge PDF Online Free" · "No Sign-Up Needed" ·
"Drag Files Into Order" · "Private — Auto-Deleted" ·
"Compress PDF in Seconds" · "Reduce PDF Size Free" ·
"JPG to PDF Converter" · "Word to PDF Online" ·
"Files Never Stored" · "Wersely PDF Tools"
Descriptions (≤90 chars):
- "Combine PDFs in your exact order. Free, no account, files deleted automatically."
- "Shrink big PDFs with real before/after sizes. No watermark on your output."
- "Convert JPG, Word, Excel & PPT to PDF online. Private temporary processing."
- "Split, rotate, protect and organize PDFs in one calm workspace. Try Wersely free."
Rules: no superlatives you can't prove ("#1", "fastest"), no
"unlimited free forever" if limits exist, match the landing tool
exactly, include price only if true ("Free" is fine for free tools).

## Negative keywords (add at account level, review search terms weekly)

`job, jobs, salary, course, tutorial, download software, crack, cracked,
keygen, torrent, apk, app download, meaning, definition, full form,
wikipedia, pdf book, pdf download free book, ebook, question paper,
syllabus, notes pdf, resume format, aadhar, pan card download,
ilovepdf, smallpdf, sejda, adobe, acrobat` (competitor terms: only bid
deliberately later, never use their names in ad copy),
`near me, shop, print shop, xerox, lamination, spiral binding`.
Also negatives for social intent you must not buy: `anonymous chat,
chat with strangers, dating, meet girls, video chat` — Wersely social
is friends-only; advertising anonymous social invites policy trouble
and the wrong users.

## Budget test plan (India, indicative — validate with live CPCs)

- Week 1–2 test: ₹500/day total. Merge ₹150, Compress ₹150,
  JPG→PDF ₹75, PDF→Word ₹50, Split ₹25, Brand ₹50 (caps, exact only).
- Success bar: landing → `tool_complete` rate ≥ 25–35% of clicks;
  cost per completed tool ≤ ₹15–30 in test (tool CPCs in India are
  often ₹5–25 for long-tail exact; head terms cost more).
- Daily: check search terms, add negatives, pause keywords with
  50+ clicks and zero completions.
- Week 3: shift budget to winners; test phrase match on winners only;
  add Hindi headlines for top 2 ad groups; test `/tools/compress`
  copy variant mentioning form-size limits (honest: actual size shown).
- Only scale (₹1,000–2,000/day) after 30+ conversions and stable CPA;
  then switch bidding to maximize conversions with a tCPA cap.
- Remarketing/Display/YouTube: later, only with consent-mode working
  and a privacy policy that names Google advertising cookies.

## Policy do / don't

DO: advertise PDF tools with accurate claims; keep Terms/Privacy/
contact reachable; honor consent (banner before gtag loads); keep
landing pages fast (always-on host, gzip, cached assets already set);
label PDF→Office as text extraction; show real compression results.
DON'T: advertise anonymous chat/confessions/question box or imply
meeting strangers/dating; don't promise exact output sizes, "100%
safe/legal", or competitor comparisons/trademark use in copy; no
fake countdowns, fake download buttons, or cloaking; no collecting
phone/OTP in ads or landing forms; don't run ads while the site is on
a sleeping free tier or before DMCA/AGPL/legal checks are done.

## Measurement map (already wired in code)

- `tool_complete` — any tool finishes (param `tool_name`)
- `merge` — merge download clicked/completed
- `signup` — free Social profile created
- First-touch `utm_*`/`gclid` stored on-device, attached to events
- Env: `GA4_ID`, `GOOGLE_ADS_ID`, `SITE_URL` (see `.env.example`);
  CSP auto-allows gtag hosts only when IDs are configured.
