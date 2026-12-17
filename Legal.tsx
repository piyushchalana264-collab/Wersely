// Shared legal copy — used on dedicated pages and inside Friends.

export function SocialResponsibilityNote() {
  return (
    <p className="mt-4 rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-sm leading-relaxed text-amber-950">
      <strong>Your safety, your decisions:</strong> Wersely provides safety tools
      (friends-only chat, server-side blocking, consent-based handle exchange,
      block &amp; report) but <strong>cannot guarantee</strong> the identity,
      behaviour or safety of any user, on or off Wersely — people may not be who
      they claim to be. You are responsible for your own actions and decisions
      when socialising: who you accept, what you share, whether you exchange
      handles, and any contact off the platform. Never share your phone number,
      password, OTP, money, bank details or home address. If anything feels
      wrong, stop, block and report — and contact local authorities in an emergency.
    </p>
  );
}

export function RulesSection() {
  return (
<section id="community-rules" className="mt-8 scroll-mt-24 rounded-2xl border border-ink/5 bg-white p-5 shadow-card">
  <h2 className="font-display text-2xl font-semibold tracking-tight">
    <span className="emoji-sway inline-block" aria-hidden>📜</span> Community Rules
  </h2>
  <SocialResponsibilityNote />
  <div className="mt-4 grid gap-6 text-sm leading-relaxed text-ink/65 md:grid-cols-2">
    <div>
      <h3 className="font-semibold text-ink">✅ Allowed</h3>
      <ul className="mt-2 list-disc space-y-1.5 pl-5">
        <li>Kind chat with accepted friends, from any region — unlimited messages, text + GIFs from the built-in original Wersely GIF picker. <strong>Messages disappear after 24 hours</strong> (deleted 24 hours after sending, for both people; friends and accounts remain).</li>
        <li><strong>Audio-only voice calls (live now)</strong> with accepted friends — peer-to-peer, ringing stops after 45 seconds, and Wersely never records or monitors calls. Blocked users cannot call you. <strong>Video calls are coming soon</strong> (concept preview only — not live yet).</li>
        <li><strong>Group chat (live now)</strong> with accepted friends — create a group, owner/admins manage members, text + emojis + built-in GIFs, reactions, popups and unread counts, messages disappear after 24 hours, and the same safety blocking as 1:1 chat. Blocking/reporting stay individual: a blocked person’s group messages stay hidden from you.</li>
        <li>Full <strong>emoji picker</strong> in chat and an <strong>animated DP character</strong> (your earned character gently moves; toggle in settings, reduced-motion respected).</li>
        <li>Message popups on any page when a friend messages you (tap to open the chat), with optional sound, optional browser notifications, and a hide-preview privacy toggle in your Friends profile.</li>
        <li>A short public bio and being listed in People, only while you choose to be open to add friends (turn it off anytime to hide and stop new requests; existing friends/chat unaffected).</li>
        <li>Sharing a social handle only through Exchange socials, when both agree.</li>
        <li><strong>Reactions</strong> on a friend’s message (one per person; deleted with the message after 24 hours), <strong>listen together</strong> to built-in original Wersely generated tracks with an accepted friend (host controls playback; no copyrighted music or external links), <strong>streaks/coins/badges</strong>, the <strong>daily hard puzzle</strong> (1000 original generated questions), <strong>anonymous compliments</strong> (one per friend per day), an opt-in <strong>anonymous question box</strong>, the <strong>confessions wall</strong> (anonymous publicly, auto-deletes in 24 hours), and <strong>team workspaces</strong> (announcements + activity counts; documents are never stored or shared in teams).</li>
        <li><strong>Reviews:</strong> one honest 1–5 star review per signed-in user (editable or deletable anytime), helpful votes on others’ reviews, and reporting a review. Wersely never seeds, buys or fakes reviews — an empty list means nobody has reviewed yet.</li>
        <li>Blocking or reporting anyone, anytime, for any reason.</li>
        <li>Deleting your account and all its social data permanently,
          anytime, from your profile — or resetting only this device’s
          local profile without deleting the account.</li>
      </ul>
      <h3 className="mt-5 font-semibold text-ink">🛡️ How moderation works</h3>
      <p className="mt-2">
        Messages are checked on the server before delivery. Blocked messages are
        never stored as chat or delivered. Each blocked attempt is a strike;
        3 strikes pause chat (1 hour → 24 hours → 7 days). Severe violations
        pause chat immediately and are flagged for owner review. Automated
        filtering isn’t perfect — please block &amp; report anything it misses.
        Messages disappear after 24 hours, so report harmful messages before
        they expire; report/moderation metadata (who, when, category, strikes)
        is kept for safety without retaining the deleted message text.
      </p>
      <h3 className="mt-5 font-semibold text-ink">📞 Voice calls (live) · 📹 Video calls (coming soon)</h3>
      <p className="mt-2">
        Calls are <strong>audio-only and peer-to-peer</strong> between accepted
        friends; Wersely only relays the connection setup after checking
        you’re friends, and <strong>never records, monitors or stores</strong>
        call audio or call history. Because calls aren’t monitored, we can’t
        hear abuse on a call — you’re responsible for who you talk to and
        what you say, the other person could record on their own device, and
        you should end the call, block &amp; report if anything feels wrong.
        Some strict networks need a TURN relay to connect; without one
        configured by the site owner, those calls may fail.
      </p>
      <h3 className="mt-5 font-semibold text-ink">🎮 Gamification, puzzle &amp; anonymous features</h3>
      <p className="mt-2">
        Coins are <strong>fun-only</strong> (no cash value, never sold or
        transferred); the daily spin is decided on the server once a day, and
        cheating may remove coins/badges/unlocks. Anonymous questions,
        compliments and confessions hide your identity from other users, but
        your account id is <strong>stored server-side</strong> so abuse can be
        reported, blocked, reviewed and acted on. All of them pass the same
        safety filter as chat and are rate-limited; confessions auto-delete
        after 24 hours and 3 reports hide a post pending review. Disclaimer:
        anonymous posts are other users’ words — Wersely cannot guarantee
        their truth or anyone’s behaviour, and you are responsible for what
        you post. Never post personal details about anyone.
      </p>
      <h3 className="mt-5 font-semibold text-ink">⭐ Reviews (real only)</h3>
      <p className="mt-2">
        Only signed-in users can review, one review each, and the public
        average/count is computed from live reviews — <strong>no seeded or
        fake reviews, ever</strong>. Review text passes the same safety filter
        as chat, submissions are rate-limited, helpful votes are one per
        person (never your own review), and <strong>3 reports hide a review
        pending owner review</strong>. Your username and DP show with your
        review; deleting your account deletes it. Reviews are other users’
        opinions — Wersely cannot guarantee their truth, and you are
        responsible for what you write.
      </p>
      <h3 className="mt-5 font-semibold text-ink">🛡️ Screenshot shield (best-effort)</h3>
      <p className="mt-2">
        Chat has a screenshot shield: it blanks when the tab or window loses
        focus or printing starts, PrintScreen blanks it and tries to clear
        the clipboard, selection/copy in the message list is locked, and a
        faint watermark shows who was viewing. But protection is
        <strong> best-effort only</strong> — a browser cannot fully block
        screenshots, and the other person could photograph their screen.
        Never share anything you couldn’t bear being kept.
      </p>
    </div>
    <div>
      <h3 className="font-semibold text-ink">🚫 Not allowed</h3>
      <ul className="mt-2 list-disc space-y-1.5 pl-5">
        <li>Phone numbers (any country, even spelled out), emails, home addresses,
          or off-platform contact details in chat.</li>
        <li>Bank/card/UPI details, OTPs, PINs, passwords, or government ID numbers.</li>
        <li>Offensive, hateful, sexual, threatening or harassing content.</li>
        <li>Sexual content involving minors — zero tolerance; may be reported to
          authorities where required by law.</li>
        <li>Drugs, weapons, fraud/scams, hacking, fake documents, gambling
          promotion, extremist praise, or encouraging self-harm.</li>
        <li>Spam, impersonation (including reserved or look-alike usernames), or re-requesting repeatedly after a decline.</li>
        <li>Abusing anonymous questions/compliments/confessions (harassment, personal details, spam, trying to identify anonymous posters), cheating gamification with fake activity/multiple accounts, or <strong>fake, bought, incentivised or multiple-account reviews</strong> — reviews must be your own honest experience.</li>
        <li>Harassing or abusive voice calls, calling repeatedly after a decline, or recording a call without consent where the law requires it.</li>
        <li>Attachments of any kind in chat — no files, images, videos, documents,
          voice notes, outside GIF/media links, or pasted file data. Only text and
          built-in picker GIFs.</li>
        <li>Sharing content you don’t have the rights to use (wallpapers, PDFs, images).</li>
      </ul>
    </div>
  </div>
</section>
  );
}

export function TermsSection() {
  return (
<section id="terms" className="mt-4 scroll-mt-24 rounded-2xl border border-ink/5 bg-white p-5 shadow-card">
  <h2 className="font-display text-2xl font-semibold tracking-tight">
    <span className="emoji-sway inline-block" aria-hidden>⚖️</span> Terms &amp; Conditions
  </h2>
  <ul className="mt-4 list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink/65">
    <li>Wersely Social is optional and free (username + password only, no email); PDF tools never need a profile. You must be
      at least 13, or your local minimum age if higher.</li>
    <li>Your username is selected once and is <strong>permanent</strong> — choose
      carefully, it can't be changed later. Reserved and look-alike
      (impersonating) names are refused. All other profile information is
      asked once at setup and edited only in your profile/settings.</li>
    <li><strong>Socialising is your responsibility.</strong> Wersely provides
      safety tools (friends-only chat, server-side blocking, consent-based
      handle exchange, block &amp; report) but cannot guarantee the identity,
      behaviour or safety of any user, on or off Wersely, and does not verify
      identity. You are responsible for your own actions and decisions when
      socialising — who you accept, what you share, whether you exchange
      handles, and any contact off the platform — and for what you send.
      Never share phone numbers, passwords, OTPs, money or your address;
      block and report if anything feels wrong. To the extent permitted by
      law, Wersely is not liable for other users’ actions or for interactions
      that move off Wersely.</li>
    <li><strong>Messages disappear after 24 hours:</strong> each message is
      deleted from the live database 24 hours after it was sent, for both
      people. Friends and accounts remain, and report/moderation metadata is
      kept without the deleted message text. Screenshots can’t be recalled.
      Chat screenshot protection is best-effort only (blanking on focus
      loss/print, PrintScreen blanking, copy lock, viewer watermark): a
      browser cannot fully block screenshots, and the other person could
      photograph their screen.</li>
    <li><strong>Voice calls</strong> are audio-only, friends-only and
      peer-to-peer; Wersely does not record or monitor them and keeps no
      call history, so it cannot verify what was said. You are responsible
      for who you voice-call and what you say — end, block and report if a
      call feels wrong. Microphone access is requested by your browser
      only when you start or accept a call.</li>
    <li><strong>Coins, badges, streaks, spins and puzzle points</strong> are a
      fun layer with no cash or real-world value; coins themselves cannot be bought, sold
      or transferred and may be adjusted if abused. Anonymous features hide
      your identity from other users but store your account server-side for
      abuse handling; you are responsible for what you ask, compliment,
      confess or announce. Teams share announcements/activity counts only —
      never document storage.</li>
    <li><strong>Premium (₹149 for 30 days) &amp; Ultra (₹399 for 30 days)</strong> are
      optional paid plans. A <strong>free Wersely login is required first</strong>:
      create your username, sign in, then choose a plan so it attaches to your
      account — paid plans cannot be bought as a guest. Checkout is
      <strong> not live until Razorpay keys are configured</strong>; Home and
      Pricing show coming-soon, test-mode or live status honestly, and no
      payment is taken while checkout is not live. When live, payment is via
      Razorpay (UPI, cards, netbanking, wallets) — a one-time monthly purchase
      for 30 days with <strong>no auto-debit</strong>. Cancel renewal anytime
      on the Pricing page; access continues until expiry. Benefits: verified
      badge (gold for Ultra), premium/golden animated DP frame, 2× activity
      coins and bigger group/team limits (40 groups owned, 100 group members,
      10 teams). Core PDF tools and Friends &amp; Chat stay free.</li>
    <li><strong>Refunds:</strong> duplicate charges, or money deducted but
      your plan did not activate — contact support with the Razorpay
      payment id for activation or a full refund. Failed payments where
      money was debited are auto-refunded by Razorpay/your bank (usually
      5–7 business days). An activated plan is generally non-refundable
      for the period used, except where consumer law requires otherwise.
      Wersely never sees or stores card/UPI credentials; Razorpay
      processes payments.</li>
    <li><strong>Reviews</strong> must be your own honest experience: one per
      account, no fake/bought/incentivised or multiple-account reviews.
      Wersely may hide or remove reviews after reports or rule breaks, and
      never seeds or fakes reviews or ratings.</li>
    <li>Exchange socials records both users’ consent, timestamps and terms version.
      Either person can decline or revoke. Wersely does not verify identity.</li>
    <li>Only upload wallpapers and files you have the rights to use. Your content
      stays yours; you give Wersely permission to process it only to provide the tool.</li>
    <li>Accounts breaking the rules may be muted, suspended or banned, and content
      removed, without notice where safety requires it.</li>
    <li>Account deletion is <strong>permanent and cannot be undone</strong>:
      profile, bio, DP, friends/requests, blocks, chat messages (sent and
      received), consent exchanges, reactions, anonymous questions/compliments/
      confessions, coins/badges/streaks/puzzle progress, team memberships,
      reports involving your account and
      moderation strikes are deleted from the live database, friends no
      longer see you, and your username becomes available again. Anything
      others already saw (screenshots, handles already exchanged) can’t be
      recalled. Returning means creating a brand-new profile and one-time
      setup, like a new person.</li>
    <li>Terms may change; the version you accepted is recorded. Continuing after a
      change means you accept the updated terms. These plain-language terms reduce
      risk but are not a legal guarantee.</li>
  </ul>
</section>
  );
}

export function PrivacySection() {
  return (
<section id="privacy-note" className="mt-4 scroll-mt-24 rounded-2xl border border-ink/5 bg-white p-5 shadow-card">
  <h2 className="font-display text-2xl font-semibold tracking-tight">
    <span className="emoji-pulse inline-block" aria-hidden>🔒</span> Privacy note
  </h2>
  <ul className="mt-4 list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink/65">
    <li>PDF documents are processed in temporary folders and deleted; never stored,
      never used for training.</li>
    <li>Social data stored: username, hashed password, auto-detected region (used silently for festival greetings, never shown on your profile, People, friends or chat; manual override only in homepage settings), sticker DP, optional bio and open-to-friends status (public only by your choice — shown in People while open; hide anytime), optional rank display toggle, optional gender (only if you choose it; private by default, never exposed in public profile/friends/chat — only your DP sticker shows; used only to choose your character reward pool and starter DP, never for ads, pricing or access; changeable and deletable anytime; “Prefer not to say” is treated equally),
      friendships, chat messages (<strong>messages disappear after 24
      hours</strong> — each message is deleted from the live database 24 hours
      after it was sent, for both people, and expired messages are never shown
      again), reports and moderation categories (metadata kept for safety,
      without deleted or blocked message text), exchange consent records,
      message reactions (deleted with their message after 24 hours),
      anonymous questions/answers, compliments and confessions (author/
      sender/asker account stored server-side for abuse handling, never
      shown to receivers/owners/public; confessions auto-delete after
      24 hours), gamification progress (streak, coins, badges, spins,
      puzzle attempts/points; leaderboards show username/points/time),
      team memberships/roles/announcements/activity counts (teams never
      store documents), your public review (rating, text, username/DP,
      helpful votes and reports — deleted with your account), and
      coming-soon interest registrations.
      Listen-together session state is in server memory only; no listening
      history is kept.
      Voice-call connection setup data (which can include network addresses)
      is held in server memory only while a call rings/connects and erased
      when it ends or ringing expires; call audio is peer-to-peer and never
      recorded, monitored or stored, and no call history is kept.
      Message-alert preferences (sound, hide preview) and
      browser-notification permission live only in your browser.
      Other social data is kept until you delete your
      account (profile → “Delete my account &amp; all data”, password +
      explicit confirmation; permanent cascade as described in the Terms),
      the owner removes it, or the database resets (see deployment notes).
      Chats are checked on the server before delivery for safety, so they are
      not end-to-end encrypted.
      Deletion removes your data from the live database immediately; copies
      outside the app — host backups/snapshots if the owner enabled them
      (until the provider rotates them) and anything other people already
      saw or screenshot — can’t be recalled by Wersely.</li>
    <li>Your browser stores your username greeting, mood, stickers/rank, vibe,
      wallpaper and recent tools locally (localStorage). “Reset this device”
      clears all of that (and your saved sign-in) without deleting your
      account; deleting your account clears it too, so your next visit is a
      brand-new setup.</li>
    <li>Screenshot protection in chat is best-effort: the chat blanks when
      the tab/window loses focus or printing starts, PrintScreen blanks it
      and tries to clear the clipboard, selection/copy in the message list
      is locked, and a faint watermark shows the viewer’s username and
      date. But a browser cannot fully block screenshots, and the other
      person could photograph their screen — captures outside Wersely
      can’t be recalled.</li>
    <li>Never share secrets in chat: even “private” chats can be screenshot by the
      other person. Wersely cannot guarantee who another user really is or how
      they will behave with anything you share, on or off the platform — you
      are responsible for your socialising decisions, so never share phone
      numbers, passwords, OTPs, money or your address, and block/report if
      anything feels wrong.</li>
  </ul>
</section>
  );
}

export function CopyrightSection() {
  return (
<section id="copyright" className="mt-4 scroll-mt-24 rounded-2xl border border-ink/5 bg-white p-5 shadow-card">
  <h2 className="font-display text-2xl font-semibold tracking-tight">
    <span className="emoji-pulse inline-block" aria-hidden>©️</span> Copyright &amp; Originality
  </h2>
  <ul className="mt-4 list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink/65">
    <li>Wersely’s built-in content is original: brand, interface, anime
      characters/stickers, themes, GIFs, greetings, memes and text were
      created for Wersely. No copyrighted characters, artwork, photos, music
      or GIFs are included.</li>
    <li>Open-source libraries and fonts are used under their licences
      (listed in THIRD_PARTY_NOTICES in the source package). Platform names
      mentioned for compatibility belong to their owners; no endorsement is implied.</li>
    <li>Anything you upload (PDFs, images, wallpapers) stays yours and is your
      responsibility — only upload content you have the rights to use.</li>
    <li>Believe something here infringes your copyright? Contact the site owner
      at the copyright/DMCA contact in the README with the work, its location,
      and your details; it will be reviewed and removed where appropriate.
      This reduces risk; it is not a legal guarantee.</li>
  </ul>
</section>
  );
}
