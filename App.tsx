import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowRight, Check, ChevronDown, Combine, Crop, Download, FileArchive, FileImage,
  FileSearch, FileText, Files, Highlighter, ImagePlus, Info, Layers, Loader2, Lock,
  LockOpen, Minimize2, PenLine, Presentation, RotateCw, ScanText, Scissors, Search,
  ShieldCheck, Sheet, SquareStack, Stamp, Trash2, Type, UploadCloud,
  Wrench, X, Hash, Palette, GitCompareArrows, FileSpreadsheet, FileType2, EyeOff,
} from 'lucide-react';
import { CATEGORIES, TOOLS, toolById, type Tool } from './tools';
// Code-split: WebGL shader + sticker gallery load after first paint.
const WebGLHero = lazy(() => import('./WebGLHero'));
const CollectionSection = lazy(() =>
  import('./Collection').then((m) => ({ default: m.CollectionSection })),
);
const SocialPage = lazy(() => import('./Social'));
// Message toasts + incoming voice calls on every page (signed-in only).
const SocialAlerts = lazy(() =>
  import('./Social').then((m) => ({ default: m.SocialAlerts })));
import FileOrder from './FileOrder';
import { Avatar, CelebrationOverlay, GreetingPanel, MemeCard, VibeToggle, useProfile } from './PersonalPanel';
import { celebrateTool, recordMerge } from './personal';
import { BackgroundStudio, SiteBackground, openBackgroundStudio } from './BackgroundStudio';
import { CopyrightSection, PrivacySection, RulesSection, TermsSection } from './Legal';
import {
  analyticsConsent, fetchPublicConfig, initAnalytics,
  setAnalyticsConsent, trackingConfigured, type PublicConfig,
} from './analytics';

const ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  merge: Combine, split: Scissors, organize: Layers, 'remove-pages': Trash2,
  'extract-pages': Files, rotate: RotateCw, 'page-numbers': Hash, compress: Minimize2,
  repair: Wrench, 'jpg-to-pdf': FileImage, 'png-to-pdf': FileImage, 'pdf-to-jpg': ImagePlus,
  'pdf-to-png': ImagePlus, 'word-to-pdf': FileType2, 'excel-to-pdf': FileSpreadsheet,
  'powerpoint-to-pdf': Presentation, 'pdf-to-word': FileType2, 'pdf-to-excel': Sheet,
  'pdf-to-powerpoint': Presentation, 'add-text': Type, 'add-image': PenLine,
  highlight: Highlighter, watermark: Stamp, background: Palette, crop: Crop,
  protect: Lock, unlock: LockOpen, redact: EyeOff, validate: ShieldCheck,
  ocr: ScanText, compare: GitCompareArrows, metadata: FileSearch, info: Info,
};

function fmtSize(n?: number) {
  if (n === undefined || n === null) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 ** 2).toFixed(2)} MB`;
}

export type Route =
  | { page: 'home' } | { page: 'tools' } | { page: 'tool'; id: string }
  | { page: 'friends' } | { page: 'characters' } | { page: 'pricing' }
  | { page: 'about' } | { page: 'coming-soon' } | { page: 'terms' }
  | { page: 'privacy' } | { page: 'rules' } | { page: 'not-found' };

const LEGACY: Record<string, string> = {
  '#tools': '#/tools', '#collection': '#/characters', '#why': '#/about', '#/why': '#/about',
  '#different': '#/about', '#privacy': '#/privacy', '#pricing': '#/pricing',
  '#coming-soon': '#/coming-soon', '#faq': '#/about',
};

export function parseRoute(hash: string): Route {
  const h = LEGACY[hash] || hash;
  if (h === '' || h === '#' || h === '#/') return { page: 'home' };
  const tool = h.match(/^#\/tool\/([\w-]+)$/);
  if (tool) return { page: 'tool', id: tool[1] };
  const simple: Record<string, Route['page']> = {
    '#/tools': 'tools', '#/friends': 'friends', '#/characters': 'characters',
    '#/pricing': 'pricing', '#/about': 'about', '#/coming-soon': 'coming-soon',
    '#/terms': 'terms', '#/privacy': 'privacy', '#/rules': 'rules',
  };
  const page = simple[h];
  return page ? ({ page } as Route) : { page: 'not-found' };
}

const TITLES: Record<string, string> = {
  home: 'Wersely — Your Documents. Perfectly Handled.',
  tools: 'All PDF Tools · Wersely', friends: 'Friends & Chat · Wersely',
  characters: 'Anime Characters · Wersely', pricing: 'Pricing · Wersely',
  about: 'What Wersely Offers · Wersely', 'coming-soon': 'Coming Soon · Wersely',
  terms: 'Terms & Conditions · Wersely', privacy: 'Privacy · Wersely',
  rules: 'Community Rules · Wersely', 'not-found': 'Page not found · Wersely',
};

function useHashRoute(): Route {
  const [hash, setHash] = useState(window.location.hash);
  const positions = useRef<Record<string, number>>({});
  const current = useRef(window.location.hash);
  const restoring = useRef(false);
  useEffect(() => {
    if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
    const sync = (restoreScroll: boolean) => {
      positions.current[current.current] = window.scrollY;
      const next = window.location.hash;
      current.current = next;
      setHash(next);
      // Fresh nav click: always land at the top so the new page visibly
      // "comes up". Back/forward (popstate): restore where they left off.
      const top = restoreScroll ? (positions.current[next] ?? 0) : 0;
      requestAnimationFrame(() => window.scrollTo({ top, behavior: 'instant' as ScrollBehavior }));
    };
    const onHash = () => { sync(restoring.current); restoring.current = false; };
    const onPop = () => { restoring.current = true; sync(true); restoring.current = false; };
    // Fallback sync: if a hashchange is ever missed (embedded webviews,
    // same-tab hash edits), re-read the hash when the tab regains focus.
    const onFocus = () => {
      if (window.location.hash !== current.current) sync(false);
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('popstate', onPop);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, []);
  const route = parseRoute(hash);
  useEffect(() => {
    const tool = route.page === 'tool' ? toolById(route.id) : undefined;
    const title = tool
      ? `${tool.name} Online Free · Wersely`
      : TITLES[route.page];
    document.title = title;
    const description = tool
      ? `${tool.blurb} Free online ${tool.name.toLowerCase()} tool by Wersely — no account needed, files processed privately and auto-deleted.`
      : 'Wersely — merge, compress, convert, organize and secure PDFs in one calm, private workspace. No account needed.';
    const canonicalPath = tool ? `/tools/${tool.id}` : '/';
    const canonical = `${window.location.origin}${canonicalPath}`;
    const setMeta = (selector: string, attr: string, value: string) => {
      let el = document.head.querySelector<HTMLMetaElement | HTMLLinkElement>(selector);
      if (!el) {
        el = document.createElement(selector.startsWith('link') ? 'link' : 'meta');
        const nameMatch = selector.match(/\[(?:name|property)="([^"]+)"/);
        if (nameMatch) {
          el.setAttribute(selector.includes('property=') ? 'property' : 'name', nameMatch[1]);
        }
        if (selector.startsWith('link')) el.setAttribute('rel', 'canonical');
        document.head.appendChild(el);
      }
      el.setAttribute(attr, value);
    };
    setMeta('meta[name="description"]', 'content', description);
    setMeta('meta[property="og:title"]', 'content', title);
    setMeta('meta[property="og:description"]', 'content', description);
    setMeta('meta[property="og:type"]', 'content', 'website');
    setMeta('meta[property="og:url"]', 'content', canonical);
    setMeta('meta[name="twitter:card"]', 'content', 'summary');
    setMeta('link[rel="canonical"]', 'href', canonical);
  }, [route.page, route.page === 'tool' ? route.id : '']);
  return route;
}

function Breadcrumbs({ trail }: { trail: [string, string?][] }) {
  return (
    <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 text-[13px] text-ink/50">
      {trail.map(([label, href], i) => (
        <span key={label} className="flex items-center gap-1.5">
          {i > 0 && <span aria-hidden className="text-ink/30">/</span>}
          {href
            ? <a href={href} className="font-medium hover:text-accent hover:underline">{label}</a>
            : <span aria-current="page" className="font-semibold text-ink">{label}</span>}
        </span>
      ))}
    </nav>
  );
}

function PageShell({ title, sub, trail, children, wide = false }: {
  title: string; sub?: string; trail: [string, string?][];
  children: React.ReactNode; wide?: boolean;
}) {
  return (
    <main className={`page-in mx-auto px-4 py-6 sm:px-5 sm:py-8 ${wide ? 'max-w-6xl' : 'max-w-3xl'}`}>
      <Breadcrumbs trail={trail} />
      <h1 className="mt-3 font-display text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h1>
      {sub && <p className="mt-2 max-w-2xl leading-relaxed text-ink/60">{sub}</p>}
      {children}
    </main>
  );
}

function Logo() {
  return (
    <a href="#/" className="flex items-center gap-2.5" aria-label="Wersely home">
      <span className="grid h-9 w-9 place-items-center rounded-xl bg-ink text-paper shadow-card">
        <svg viewBox="0 0 64 64" className="h-6 w-6" aria-hidden><path d="M6 12 L18 54 L32 27 L46 54 L58 12 L48 12 L41 36 L32 16 L23 36 L16 12 Z" fill="currentColor" /><circle cx="54" cy="54" r="5" fill="#C9A227" /></svg>
      </span>
      <span className="font-display text-[22px] font-semibold tracking-tight">Wersely</span>
    </a>
  );
}

const NAV_LINKS: [string, string, Route['page'][]][] = [
  ['Home', '#/', ['home']],
  ['Tools', '#/tools', ['tools', 'tool']],
  ['Characters', '#/characters', ['characters']],
  ['Friends', '#/friends', ['friends']],
  ['Why Wersely', '#/about', ['about', 'coming-soon']],
  ['Pricing', '#/pricing', ['pricing']],
];

/** Nav clicks are real anchors (href="#/..."), and this handler makes
 *  navigation explicit so a click can never feel dead: same-page clicks
 *  scroll to top, other clicks set the hash (firing hashchange). */
function goNav(href: string) {
  return (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // new-tab etc.
    e.preventDefault();
    if (window.location.hash === href || (href === '#/' && !window.location.hash)) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      window.location.hash = href;
    }
  };
}

function Nav({ route }: { route: Route }) {
  const profile = useProfile();
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); }, [route.page]);
  const linkCls = (pages: Route['page'][]) =>
    `inline-flex min-h-[44px] cursor-pointer items-center rounded-full px-3 py-2 transition hover:bg-ink/5 hover:text-ink ${pages.includes(route.page) ? 'bg-ink text-paper hover:bg-ink hover:text-paper' : ''}`;
  return (
    <header className="safe-top sticky top-0 z-40 border-b border-ink/10 bg-paper/90 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-4 sm:px-5">
        <Logo />
        <nav aria-label="Main" className="hidden items-center gap-1 text-sm font-medium text-ink/70 lg:flex">
          {NAV_LINKS.map(([label, href, pages]) => (
            <a key={href} href={href} onClick={goNav(href)} aria-current={pages.includes(route.page) ? 'page' : undefined} className={linkCls(pages)}>{label}</a>
          ))}
        </nav>
        <div className="flex items-center gap-2 sm:gap-3">
          <button type="button" onClick={openBackgroundStudio}
            className="hidden min-h-[44px] items-center gap-1.5 rounded-full border border-ink/10 bg-white px-3.5 py-1.5 text-xs font-semibold shadow-card transition hover:border-accent hover:text-accent active:scale-95 md:inline-flex"
            title="Change wallpaper / background">
            <span className="emoji-float inline-block" aria-hidden>🎨</span> Wallpaper
          </button>
          <span className="hidden xl:inline-flex"><VibeToggle profile={profile} /></span>
          {(profile.username || profile.dpStickerId) && (
            <a href="#/characters" className="hidden items-center gap-2 rounded-full border border-ink/10 bg-white py-1 pl-1 pr-3 text-sm font-semibold shadow-card transition hover:border-accent sm:inline-flex" title="Your characters">
              <Avatar profile={profile} size="h-7 w-7" />
              <span className="max-w-[110px] truncate">{profile.username || 'Collector'}</span>
            </a>
          )}
          <a href="#/tools" className="hidden rounded-lg bg-ink px-4 py-2 text-sm font-semibold text-paper shadow-card transition hover:bg-accent active:scale-[0.98] sm:block">
            Start Processing
          </a>
          <button type="button" aria-expanded={open} aria-label={open ? 'Close menu' : 'Open menu'}
            onClick={() => setOpen((v) => !v)}
            className="grid min-h-[44px] min-w-[44px] place-items-center rounded-lg border border-ink/10 bg-white text-lg shadow-card lg:hidden">
            {open ? '✕' : '☰'}
          </button>
        </div>
      </div>
      {open && (
        <nav aria-label="Mobile" className="border-t border-ink/10 bg-paper px-4 pb-4 pt-2 lg:hidden">
          <ul className="grid grid-cols-2 gap-1.5 text-sm font-medium">
            {NAV_LINKS.map(([label, href, pages]) => (
              <li key={href}>
                <a href={href} onClick={goNav(href)} aria-current={pages.includes(route.page) ? 'page' : undefined}
                  className={`flex min-h-[44px] items-center rounded-xl px-3.5 ${pages.includes(route.page) ? 'bg-ink text-paper' : 'bg-white text-ink/75 shadow-card'}`}>
                  {label}
                </a>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" onClick={openBackgroundStudio}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-ink/10 bg-white px-3.5 text-xs font-semibold shadow-card">
              <span className="emoji-float inline-block" aria-hidden>🎨</span> Wallpaper
            </button>
            <VibeToggle profile={profile} />
            <a href="#/coming-soon" className="inline-flex min-h-[44px] items-center rounded-full bg-white px-3.5 text-xs font-semibold shadow-card">Coming soon</a>
          </div>
        </nav>
      )}
    </header>
  );
}

function Footer() {
  return (
    <footer className="safe-bottom border-t border-ink/5 bg-white">
      <div className="mx-auto max-w-6xl px-4 py-8 sm:px-5">
        <div className="flex flex-col justify-between gap-8 md:flex-row">
          <div>
            <Logo />
            <p className="mt-3 max-w-xs text-sm text-ink/55">
              Your Documents. Perfectly Handled. A calm, private workspace
              for the documents that matter — no account needed for tools,
              Friends &amp; Chat is optional.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-10 text-sm sm:grid-cols-3">
            <div>
              <p className="font-semibold">Wersely</p>
              <ul className="mt-3 space-y-2 text-ink/55">
                <li><a className="hover:text-accent" href="#/tools">All tools</a></li>
                <li><a className="hover:text-accent" href="#/characters">Characters</a></li>
                <li><a className="hover:text-accent" href="#/friends">Friends &amp; Chat</a></li>
                <li><a className="hover:text-accent" href="#/pricing">Pricing</a></li>
                <li><a className="hover:text-accent" href="#/about">Why Wersely</a></li>
                <li><a className="hover:text-accent" href="#/coming-soon">Coming soon</a></li>
              </ul>
            </div>
            {CATEGORIES.slice(0, 2).map((c) => (
              <div key={c}>
                <p className="font-semibold">{c}</p>
                <ul className="mt-3 space-y-2 text-ink/55">
                  {TOOLS.filter((t) => t.category === c).slice(0, 4).map((t) => (
                    <li key={t.id}><a className="hover:text-accent" href={`#/tool/${t.id}`}>{t.name}</a></li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
        <div className="mt-8 border-t border-ink/5 pt-4 text-center">
          <p className="text-sm text-ink/50">© {new Date().getFullYear()} Wersely. All rights reserved.</p>
          <p className="mt-2 text-xs text-ink/45">
            <a href="#/rules" className="hover:text-accent hover:underline">Community Rules</a>
            {' · '}<a href="#/terms" className="hover:text-accent hover:underline">Terms &amp; Conditions</a>
            {' · '}<a href="#/privacy" className="hover:text-accent hover:underline">Privacy</a>
            {' · '}<a href="#/friends" className="hover:text-accent hover:underline">Friends &amp; Chat safety</a>
          </p>
          <p className="mt-3 text-sm font-medium tracking-wide text-ink/70">
            Made with <span className="heart" role="img" aria-label="love">❤️</span>
          </p>
        </div>
      </div>
    </footer>
  );
}

function ToolCard({ tool, index }: { tool: Tool; index?: number }) {
  const Icon = ICONS[tool.id] || FileText;
  return (
    <a
      href={`#/tool/${tool.id}`}
      className="tool-card group relative cursor-pointer overflow-hidden rounded-xl border border-ink/10 bg-white p-4 transition duration-200 hover:-translate-y-0.5 hover:border-ink/25 hover:shadow-lift focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <span aria-hidden className="absolute inset-x-0 top-0 h-[2px] origin-left scale-x-0 bg-gradient-to-r from-accent via-accent to-gold transition-transform duration-300 group-hover:scale-x-100" />
      <div className="flex items-start justify-between">
        <span className="grid h-10 w-10 place-items-center rounded-lg border border-ink/10 bg-paper text-ink transition group-hover:border-accent group-hover:bg-accent group-hover:text-white">
          <Icon className="h-5 w-5" />
        </span>
        {index !== undefined && (
          <span className="font-mono text-[11px] tabular-nums tracking-widest text-ink/30">
            {String(index + 1).padStart(2, '0')}
          </span>
        )}
      </div>
      <h3 className="mt-3 text-[15px] font-semibold tracking-tight">{tool.name}</h3>
      <p className="mt-1 text-[13px] leading-snug text-ink/55">{tool.blurb}</p>
      <span className="mt-3 inline-flex items-center gap-1.5 text-[13px] font-semibold text-accent">
        Open tool
        <ArrowRight className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-1" />
      </span>
    </a>
  );
}

function SectionHeading({ index, title, sub }: { index: string; title: string; sub?: string }) {
  return (
    <div>
      <p className="flex items-center gap-3 font-mono text-[11px] font-semibold uppercase tracking-[0.22em] text-ink/40">
        <span className="text-gold">{index}</span>
        <span aria-hidden className="h-px w-10 bg-ink/20" />
        {title}
      </p>
      {sub && <p className="mt-3 max-w-xl text-ink/55">{sub}</p>}
    </div>
  );
}

const FAQS = [
  ['Do I need an account?', 'No. Every core tool works without registration. Upload, process, download — done.'],
  ['What happens to my files?', 'Files are processed in a private temporary folder and deleted automatically. Download links work once and expire within minutes. Your documents are never used for training and never kept as an archive.'],
  ['Is the free plan really free?', 'Yes — merging, splitting, organizing, basic compression and image conversion are free, with no forced watermark on your output.'],
  ['Do Premium and Ultra require a login?', 'Yes. Create your free Wersely username first, then sign in before checkout so Premium (₹149 for 30 days) or Ultra (₹399 for 30 days) attaches to your account. PDF tools do not need an account. Checkout is not live until Razorpay keys are configured on the server — Home and Pricing show the current status, and no payment is taken while it says coming soon or test mode.'],
  ['How accurate is PDF to Word?', 'It is an honest text-based extraction: words and page breaks are preserved, but exact layout and styling are not. We label it that way instead of pretending otherwise.'],
  ['Are Friends & Chat live?', 'Yes — Friends & Chat is live now in this deployed edition, not coming soon. Create a free Social profile, send or accept friend requests, chat with unlimited messages that disappear after 24 hours, make audio-only voice calls to accepted friends (live now, peer-to-peer, never recorded by Wersely), and use live group chat with accepted friends (reactions, popups, unread counts, 24-hour disappearing messages). Video calls are coming soon — concept preview only, not live yet. Message popups can alert you on any page, with optional sound, browser notifications, and a hide-preview privacy toggle. Chat also has a full emoji picker, and your earned character DP gently animates (toggle in settings).'],
  ['Is Wersely Social safe?', 'Creating a free Social profile is optional (username + password, no email; add a bio and stay open to add friends only if you want). Chat is friends-only after a request is accepted, with unlimited messages, and messages disappear after 24 hours (deleted 24 hours after sending, for both people; screenshots cannot be recalled). Chat has a best-effort screenshot shield (blanks on focus loss/print, PrintScreen blanking, copy lock, viewer watermark), but a browser can’t fully block screenshots and the other person could photograph their screen. Offensive content, phone numbers (any region), emails, bank/OTP/ID details and illegal activity are blocked on the server before delivery, with strikes and mutes for repeat violations. Social handles can be exchanged only when both people consent. Automated filtering is not perfect, so block and report are always available. Wersely provides these safety tools but cannot guarantee any user’s identity, behaviour or safety, on or off Wersely — you are responsible for your own actions and decisions when socialising: who you accept, what you share, and any off-platform contact. Never share phone, password, OTP, money or address; block and report if anything feels wrong.'],
  ['What are streaks, coins, badges and the daily puzzle?', 'A fun layer on your free Social profile: daily streaks for activity, fun-only Wersely coins (no cash value, never sold) for merges/tools/check-ins, badges like Night Owl and Social Star, a server-decided daily spin wheel, and coin unlocks for cosmetic accents/frames/character tokens. The daily hard puzzle is one of 1000 original generated questions — same for everyone, timed, one attempt, coins and leaderboard points for correct answers. Guests keep a local-only fallback in their browser.'],
  ['What is listen together, anonymous questions, compliments and confessions?', 'Listen together plays built-in original Wersely generated tracks in sync with an accepted friend (host controls playback; no copyrighted music or external links). The anonymous question box is opt-in: askers are anonymous to you, but their account is stored server-side so abuse can be reported/blocked. Daily compliments are anonymous to the receiver, one per friend per day. The confessions wall is anonymous publicly, safety-filtered, and posts auto-delete after 24 hours. Message reactions disappear with their message after 24 hours.'],
  ['Is Wera AI live on Wersely?', 'Not yet — Wera AI is coming soon (concept preview only): Ask Wera about your PDF, summary, translate, write/rewrite, resume maker, presentation maker, website builder (prompt to website), poster/image maker and study helper. Tap Notify me per capability on the Coming Soon page; Wera does not run on your documents today, documents are never used for training, and Wera is positioned for Ultra when it launches — it is not included in any plan today.'],
  ['Are the reviews on the homepage real?', 'Yes — or there are none yet. Only signed-in users can leave one 1–5 star review each (editable or deletable anytime), the average and count come from live reviews in the database, and Wersely never seeds, buys or fakes reviews. An empty reviews section honestly means nobody has reviewed yet. Review text passes the same safety filter as chat, and 3 reports hide a review pending owner review.'],
  ['Do teams store my documents?', 'No. Team workspaces share member lists, roles, announcements and activity counts only. Documents are never stored or shared in a team — PDFs are processed temporarily and deleted, as always.'],
  ['Can I use my own wallpaper?', 'Yes — Background Studio offers the Aurora and Ink Flow themes, and lets you add your own wallpaper. Only upload wallpapers and files you have the rights to use.'],
  ['Which conversions need extra engines?', 'Word/Excel/PowerPoint to PDF uses LibreOffice on the server, and OCR uses OCRmyPDF/Tesseract. If an engine is not installed on a deployment, the tool says so clearly instead of faking a result.'],
];

/** Smooth FAQ accordion — tap a question, answer pulls open like premium sites. */
function FaqSection() {
  const [open, setOpen] = useState<number | null>(0);
  const baseId = useId().replace(/[^a-zA-Z0-9]/g, '');
  return (
    <section id="faq" className="mx-auto max-w-3xl scroll-mt-20 px-4 pb-12 sm:px-5">
      <h2 className="text-center font-display text-3xl font-semibold tracking-tight">Frequently asked questions</h2>
      <p className="mt-2 text-center text-sm text-ink/50">Tap a question to open it.</p>
      <div className="mt-6 divide-y divide-ink/5 overflow-hidden rounded-3xl border border-ink/5 bg-white shadow-card">
        {FAQS.map(([q, a], i) => {
          const isOpen = open === i;
          const panelId = `faq-${baseId}-${i}`;
          return (
            <div key={q}>
              <h3>
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  onClick={() => setOpen(isOpen ? null : i)}
                  className={`flex min-h-[52px] w-full cursor-pointer items-center justify-between gap-3 px-4 py-3.5 text-left font-semibold transition-colors hover:bg-paper focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:px-5 ${isOpen ? 'text-accent' : ''}`}
                >
                  <span>{q}</span>
                  <span aria-hidden className={`grid h-7 w-7 shrink-0 place-items-center rounded-full transition-all duration-300 ${isOpen ? 'rotate-180 bg-accent text-white' : 'bg-ink/5 text-ink/45'}`}>
                    <ChevronDown className="h-4 w-4" />
                  </span>
                </button>
              </h3>
              <div
                id={panelId}
                role="region"
                aria-hidden={!isOpen}
                className="grid transition-[grid-template-rows] duration-300 ease-out"
                style={{ gridTemplateRows: isOpen ? '1fr' : '0fr' }}
              >
                <div className="overflow-hidden">
                  <p className={`px-4 pb-4 text-sm leading-relaxed text-ink/60 transition-opacity duration-300 sm:px-5 ${isOpen ? 'opacity-100' : 'opacity-0'}`}>{a}</p>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

type BillingPlan = { tier: string; name: string; price_inr: number; days: number };
type BillingState = {
  plans: BillingPlan[];
  configured: boolean;
  testMode: boolean;
  checkoutLive: boolean;
  status: string;
  myTier: string | null;
  until: number | null;
  loading: boolean;
  loadError: boolean;
  reload: () => void;
};

const DEFAULT_BILLING_PLANS: BillingPlan[] = [
  { tier: 'premium', name: 'Premium', price_inr: 149, days: 30 },
  { tier: 'ultra', name: 'Ultra', price_inr: 399, days: 30 },
];

/** One source of truth for Home + Pricing plan prices and checkout status.
 *  Checkout is only "live" when the server reports Razorpay live keys are
 *  configured; test keys and missing keys are labelled honestly. */
function useBillingPlans(): BillingState {
  const [plans, setPlans] = useState<BillingPlan[]>(DEFAULT_BILLING_PLANS);
  const [configured, setConfigured] = useState(false);
  const [testMode, setTestMode] = useState(false);
  const [checkoutLive, setCheckoutLive] = useState(false);
  const [status, setStatus] = useState('checking');
  const [myTier, setMyTier] = useState<string | null>(null);
  const [until, setUntil] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const reload = () => {
    const token = localStorage.getItem('wersely-social-token');
    setLoading(true);
    fetch('/api/social/billing/plans', {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    }).then(async (r) => {
      if (!r.ok) throw new Error('billing status unavailable');
      return r.json();
    }).then((d) => {
      if (Array.isArray(d.plans) && d.plans.length) setPlans(d.plans);
      const isConfigured = Boolean(d.configured);
      const isTestMode = Boolean(d.test_mode);
      setConfigured(isConfigured);
      setTestMode(isTestMode);
      // Older servers may not send checkout_live; derive it the same way.
      setCheckoutLive(
        typeof d.checkout_live === 'boolean'
          ? d.checkout_live
          : isConfigured && !isTestMode,
      );
      setStatus(typeof d.checkout_status === 'string'
        ? d.checkout_status
        : !isConfigured ? 'coming_soon' : isTestMode ? 'test_mode' : 'live');
      if (d.me) {
        setMyTier(d.me.tier || null);
        setUntil(d.me.premium_until || null);
      } else {
        setMyTier(null);
        setUntil(null);
      }
      setLoadError(false);
    }).catch(() => {
      setConfigured(false);
      setTestMode(false);
      setCheckoutLive(false);
      setStatus('unavailable');
      setLoadError(true);
    }).finally(() => setLoading(false));
  };
  useEffect(reload, []);

  return {
    plans, configured, testMode, checkoutLive, status, myTier, until,
    loading, loadError, reload,
  };
}

function billingPrice(billing: BillingState, tier: 'premium' | 'ultra') {
  return billing.plans.find((p) => p.tier === tier)?.price_inr
    ?? (tier === 'ultra' ? 399 : 149);
}

function billingDays(billing: BillingState) {
  return billing.plans[0]?.days ?? 30;
}

function checkoutStatusCopy(billing: BillingState) {
  if (billing.loading) {
    return {
      badge: 'Checking status',
      title: 'Checking whether checkout is live…',
      body: 'Paid plans need a free Wersely login first. No payment is taken from this section.',
      tone: 'border-ink/10 bg-white text-ink/65',
      badgeTone: 'bg-ink/10 text-ink/60',
    };
  }
  if (billing.loadError || billing.status === 'unavailable') {
    return {
      badge: 'Not yet live',
      title: 'Checkout status unavailable — payments are not live here',
      body: 'We could not confirm Razorpay setup, so Wersely is not taking payment from this page. Create your free login now; your plan will attach to that username when checkout opens.',
      tone: 'border-amber-300/60 bg-amber-50 text-amber-900',
      badgeTone: 'bg-amber-500 text-white',
    };
  }
  if (!billing.configured) {
    return {
      badge: 'Coming soon · Not yet live',
      title: 'Paid checkout is coming soon — it is not live yet',
      body: 'Razorpay keys are not configured on this server, so no payment can be taken and there is no fake checkout. Create your free Wersely login first; Premium or Ultra will attach to that username when checkout opens.',
      tone: 'border-amber-300/60 bg-amber-50 text-amber-900',
      badgeTone: 'bg-amber-500 text-white',
    };
  }
  if (billing.testMode || !billing.checkoutLive) {
    return {
      badge: 'Test mode · Real payments not live',
      title: 'Razorpay test mode — real payments are not live yet',
      body: 'Only Razorpay test UPI/cards work right now and no real money moves. A free Wersely login is still required first, and the plan attaches to your username.',
      tone: 'border-gold/40 bg-gold/10 text-ink/70',
      badgeTone: 'bg-gold text-ink',
    };
  }
  return {
    badge: 'Checkout live',
    title: 'Checkout is live for signed-in Wersely accounts',
    body: 'Create or sign in to your free Wersely account first. Your paid plan attaches to that username and is paid via Razorpay (UPI, cards, netbanking or wallets).',
    tone: 'border-emerald-500/30 bg-emerald-500/10 text-ink/70',
    badgeTone: 'bg-emerald-600 text-white',
  };
}

function CheckoutStatusBanner({ billing }: { billing: BillingState }) {
  const copy = checkoutStatusCopy(billing);
  return (
    <div className={`rounded-2xl border p-4 shadow-card ${copy.tone}`} role="status">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider ${copy.badgeTone}`}>
          {copy.badge}
        </span>
        <p className="font-semibold tracking-tight text-ink">{copy.title}</p>
      </div>
      <p className="mt-2 text-sm leading-relaxed">{copy.body}</p>
    </div>
  );
}

function PaidLoginSteps({ signedIn, checkoutLive }: { signedIn: boolean; checkoutLive: boolean }) {
  const steps = [
    ['1', 'Create your free login', 'Choose a permanent Wersely username and password on the Friends page. PDF tools stay free without an account.'],
    ['2', 'Sign in with that username', 'Paid plans cannot be bought as a guest — the plan, badge, coins and limits attach to your account.'],
    ['3', checkoutLive ? 'Choose Premium or Ultra' : 'Choose your plan when checkout opens',
      checkoutLive
        ? 'Pay once via Razorpay for 30 days. No auto-debit; renew only when you choose.'
        : 'Until Razorpay is configured, checkout stays closed and no payment is taken.'],
  ];
  return (
    <div className="rounded-2xl border border-ink/5 bg-white p-4 shadow-card sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-xl font-semibold tracking-tight">Login first, then paid</h3>
        <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${signedIn ? 'bg-emerald-100 text-emerald-700' : 'bg-accent-soft text-accent'}`}>
          {signedIn ? '✓ Signed in on this device' : 'Free login required for paid plans'}
        </span>
      </div>
      <ol className="mt-4 grid gap-3 md:grid-cols-3">
        {steps.map(([n, title, body]) => (
          <li key={n} className="rounded-xl bg-paper p-3.5">
            <span className="grid h-7 w-7 place-items-center rounded-full bg-ink text-xs font-bold text-paper">{n}</span>
            <p className="mt-2.5 text-sm font-semibold">{title}</p>
            <p className="mt-1 text-[13px] leading-snug text-ink/55">{body}</p>
          </li>
        ))}
      </ol>
      {!signedIn && (
        <a href="#/friends" className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-paper transition hover:bg-accent active:scale-95">
          Create free Wersely login <ArrowRight className="h-4 w-4" />
        </a>
      )}
    </div>
  );
}

function PlanComparisonTable({ billing }: { billing: BillingState }) {
  const premium = billingPrice(billing, 'premium');
  const ultra = billingPrice(billing, 'ultra');
  const days = billingDays(billing);
  const rows: [string, string, string, string][] = [
    ['Price', '₹0 forever', `₹${premium} / ${days} days`, `₹${ultra} / ${days} days`],
    ['Account for PDF tools', 'Not needed', 'Not needed', 'Not needed'],
    ['Wersely login for the plan', 'Optional free Social profile', 'Required — free login first', 'Required — free login first'],
    ['Core PDF tools', '✓ Included', '✓ Included', '✓ Included'],
    ['Friends, chat, group chat & voice calls', '✓ Included with free profile', '✓ Included', '✓ Included'],
    ['Safety: blocking, reporting & moderation', '✓ Always free', '✓ Always free', '✓ Always free'],
    ['Verified badge', '—', '✓ Premium badge', '✓ Ultra gold badge'],
    ['Animated DP frame', 'Standard frame', 'Premium frame', 'Golden Ultra frame'],
    ['Activity coins', '1×', '2×', '2×'],
    ['Groups you own', 'Up to 20', 'Up to 40', 'Up to 40'],
    ['Members in your groups', 'Up to 50', 'Up to 100', 'Up to 100'],
    ['Teams you own', 'Up to 5', 'Up to 10', 'Up to 10'],
    ['Payment & renewal', 'No payment', 'One-time Razorpay payment · no auto-debit', 'One-time Razorpay payment · no auto-debit'],
    ['Receipts on Pricing page', '—', '✓ Included', '✓ Included'],
  ];
  const cell = (value: string) => value === '—'
    ? <span className="text-ink/30" aria-label="Not included">—</span>
    : value;
  return (
    <div className="overflow-hidden rounded-2xl border border-ink/5 bg-white shadow-card">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[680px] border-collapse text-left text-sm">
          <caption className="px-4 pt-4 text-left font-display text-xl font-semibold tracking-tight sm:px-5">
            Compare Free, Premium and Ultra
          </caption>
          <thead>
            <tr className="border-b border-ink/10 text-ink/55">
              <th scope="col" className="px-4 py-3 font-semibold sm:px-5">Feature</th>
              <th scope="col" className="px-4 py-3 font-semibold">Free</th>
              <th scope="col" className="bg-accent-soft/50 px-4 py-3 font-semibold text-ink">Premium ⭐</th>
              <th scope="col" className="px-4 py-3 font-semibold text-ink">Ultra 👑</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ink/5">
            {rows.map(([feature, free, premiumValue, ultraValue]) => (
              <tr key={feature}>
                <th scope="row" className="px-4 py-3 font-medium text-ink/75 sm:px-5">{feature}</th>
                <td className="px-4 py-3 text-ink/60">{cell(free)}</td>
                <td className="bg-accent-soft/30 px-4 py-3 font-medium text-ink/75">{cell(premiumValue)}</td>
                <td className="px-4 py-3 text-ink/65">{cell(ultraValue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="border-t border-ink/5 px-4 py-3 text-[13px] leading-relaxed text-ink/50 sm:px-5">
        Ultra’s difference today is the gold badge and golden animated DP frame, with Wera AI positioned for Ultra when it launches (coming soon — not live yet, not included in any plan today); Premium and Ultra
        currently share the same coin multiplier and group/team limits. Safety features are
        never paywalled.
      </p>
    </div>
  );
}

function HomePaidPlansSection() {
  const billing = useBillingPlans();
  const signedIn = Boolean(localStorage.getItem('wersely-social-token'));
  const status = checkoutStatusCopy(billing);
  const premium = billingPrice(billing, 'premium');
  const ultra = billingPrice(billing, 'ultra');
  const days = billingDays(billing);
  const paidCta = (tier: 'premium' | 'ultra') => {
    if (!signedIn) return { href: '#/friends', label: 'Create free login first' };
    if (billing.loading) return { href: '#/pricing', label: 'Checking checkout…' };
    if (!billing.checkoutLive) return { href: '#/pricing', label: 'See checkout status' };
    return { href: '#/pricing', label: `Choose ${tier === 'ultra' ? 'Ultra' : 'Premium'}` };
  };
  const cards = [
    {
      name: 'Free', emoji: '🌱', price: '₹0', period: 'forever',
      blurb: 'Everything essential, with no forced watermark.',
      features: ['All core PDF tools', 'Friends, chat, group chat & voice calls', 'Characters, coins & daily puzzle', 'No account needed for tools'],
      href: '#/tools', cta: 'Start free', highlight: false, badge: 'Free',
    },
    {
      name: 'Premium', emoji: '⭐', price: `₹${premium}`, period: `${days} days`,
      blurb: 'Status, comfort and bigger social limits.',
      features: ['Verified Premium badge', 'Premium animated DP frame', '2× activity coins', 'Groups up to 100 members · 10 teams'],
      ...paidCta('premium'), highlight: true, badge: status.badge,
    },
    {
      name: 'Ultra', emoji: '👑', price: `₹${ultra}`, period: `${days} days`,
      blurb: 'The golden treatment for Wersely regulars.',
      features: ['Everything in Premium', 'Ultra gold verified badge', 'Golden animated DP frame', '🤖 Wera AI first access when it launches (coming soon — not live, not included today)'],
      ...paidCta('ultra'), highlight: false, badge: status.badge,
    },
  ];
  return (
    <section id="paid-plans" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-6 sm:px-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <SectionHeading index="03" title="Paid plans"
          sub="Free stays genuinely useful. Premium and Ultra are optional — and they require a free Wersely login so the plan attaches to your username." />
        <a href="#/pricing" className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-semibold text-accent hover:underline">
          Full pricing &amp; refunds <ArrowRight className="h-4 w-4" />
        </a>
      </div>

      <div className="mt-5">
        <CheckoutStatusBanner billing={billing} />
      </div>

      <div className="mt-4 grid gap-3 md:grid-cols-3">
        {cards.map((card) => (
          <article key={card.name}
            className={`relative rounded-2xl border p-5 shadow-card ${card.highlight ? 'border-accent/40 bg-accent-soft/40' : 'border-ink/5 bg-white'}`}>
            <span className={`absolute right-4 top-4 max-w-[150px] rounded-full px-2.5 py-1 text-center text-[10px] font-bold uppercase leading-tight tracking-wide ${card.name === 'Free' ? 'bg-emerald-100 text-emerald-700' : status.badgeTone}`}>
              {card.badge}
            </span>
            <p className="pr-28 font-semibold">{card.name} <span className="emoji-float inline-block" aria-hidden>{card.emoji}</span></p>
            <p className="mt-1 min-h-[40px] text-sm leading-snug text-ink/55">{card.blurb}</p>
            <p className="mt-2 font-display text-3xl font-semibold">
              {card.price}<span className="text-base font-normal text-ink/45"> / {card.period}</span>
            </p>
            {card.name !== 'Free' && (
              <p className="mt-1 text-xs font-semibold text-accent">Free Wersely login required</p>
            )}
            <ul className="mt-5 space-y-2.5 text-sm text-ink/65">
              {card.features.map((f) => (
                <li key={f} className="flex gap-2">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" />{f}
                </li>
              ))}
            </ul>
            <a href={card.href}
              className={`mt-7 block min-h-[44px] rounded-full py-2.5 text-center text-sm font-semibold transition active:scale-[0.98] ${card.highlight ? 'bg-ink text-paper hover:bg-accent' : 'border border-ink/10 bg-white text-ink/75 hover:border-accent hover:text-accent'}`}>
              {card.cta}
            </a>
          </article>
        ))}
      </div>

      <div className="mt-4 grid gap-4">
        <PaidLoginSteps signedIn={signedIn} checkoutLive={billing.checkoutLive} />
        <PlanComparisonTable billing={billing} />
      </div>
      <p className="mt-3 text-center text-[13px] leading-relaxed text-ink/50">
        One-time monthly purchase when checkout opens — no auto-debit. Cancel renewal anytime
        on the Pricing page and keep access until expiry. See the{' '}
        <a href="#/pricing" className="font-semibold text-accent underline">refund &amp; cancellation policy</a>.
      </p>
    </section>
  );
}

function WhyDifferentSection() {
  const cards: [string, string, string, string][] = [
    ['🧰', 'PDF tools that really work',
      'Merge, compress, convert, organize, secure and OCR — real processing with honest labels, drag-to-reorder merge, no forced watermark, no account needed.',
      '#/tools'],
    ['🤝', 'Friends, chat & voice — built in',
      'Optional free Social profile, friends-only chat and group chat, live audio voice calls, emoji + GIF picker, reactions and listen-together. Other PDF sites stop at the download.',
      '#/friends'],
    ['🎴', 'Anime characters & gamification',
      'Every 2 merges earns an original anime character for your animated DP. Streaks, coins, badges, a daily spin and a 1000-question daily hard puzzle keep it fun.',
      '#/characters'],
    ['⏳', '24-hour privacy by design',
      'Documents are processed temporarily and deleted, downloads are one-time links, and chat messages disappear after 24 hours — for both people.',
      '#/privacy'],
    ['🛡️', 'Safety before delivery',
      'Offensive content, phone numbers, emails and bank/OTP/ID details are blocked on the server before they reach anyone — no phone-number sharing, ever. Handles move only with mutual consent.',
      '#/rules'],
    ['🏢', 'Corporate-ready teams',
      'Team workspaces with owner/admin/member roles, announcements and activity counts — documents are never stored or shared in teams. Premium raises group/team limits; safety stays free.',
      '#/friends'],
  ];
  return (
    <section id="why-different" className="border-y border-ink/5 bg-white">
      <div className="mx-auto max-w-6xl scroll-mt-20 px-4 py-8 sm:px-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <SectionHeading index="✦" title="Why Wersely is different"
            sub="A social app and a corporate workspace in one place — serious PDF power, safe friends and voice, team tools for work. Gen Z energy, corporate calm, your choice." />
          <a href="#/about" className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-semibold text-accent hover:underline">
            The full story <ArrowRight className="h-4 w-4" />
          </a>
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {cards.map(([emoji, name, blurb, href]) => (
            <a key={name} href={href}
              className="group rounded-2xl border border-ink/5 bg-paper p-4 shadow-card transition duration-200 hover:-translate-y-0.5 hover:border-ink/20 hover:shadow-lift focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
              <p className="text-2xl" aria-hidden><span className="emoji-float inline-block">{emoji}</span></p>
              <h3 className="mt-2 font-semibold tracking-tight">{name}</h3>
              <p className="mt-1 text-[13px] leading-snug text-ink/55">{blurb}</p>
            </a>
          ))}
        </div>

        <div className="mt-6 overflow-hidden rounded-2xl border border-ink/5 bg-paper shadow-card">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] border-collapse text-left text-sm">
              <caption className="px-4 pt-4 text-left font-display text-xl font-semibold tracking-tight sm:px-5">
                One workspace, three jobs
                <span className="mt-1 block font-sans text-[13px] font-normal leading-relaxed text-ink/50">
                  Compared with generic categories only — no competitor names,
                  and every Wersely claim below is live today unless marked.
                </span>
              </caption>
              <thead>
                <tr className="border-b border-ink/10 text-ink/55">
                  <th scope="col" className="px-4 py-3 font-semibold sm:px-5">What you need</th>
                  <th scope="col" className="bg-accent-soft/50 px-4 py-3 font-semibold text-ink">Wersely ❤️</th>
                  <th scope="col" className="px-4 py-3 font-semibold">PDF-only tools</th>
                  <th scope="col" className="px-4 py-3 font-semibold">Social-only apps</th>
                  <th scope="col" className="px-4 py-3 font-semibold">Corporate chat tools</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink/5">
                {[
                  ['Merge, compress, convert, OCR PDFs', '✓ Built in, free core', '✓ Their whole job', '—', '—'],
                  ['Friends, group chat & voice calls', '✓ Live, friends-only', '—', '✓ Their whole job', '✓ Work channels'],
                  ['Team roles, announcements, activity', '✓ Owner/admin/member', '—', '—', '✓ Usually paid seats'],
                  ['Anime characters, streaks, daily puzzle', '✓ Every 2 merges + daily', '—', 'Sometimes', '—'],
                  ['Messages disappear after 24 hours', '✓ By design', '—', 'Optional timers', 'Rarely'],
                  ['Phone numbers blocked before delivery', '✓ Server-side, always', '—', 'Rarely', 'Rarely'],
                  ['Documents auto-deleted, one-time links', '✓ By architecture', 'Varies', '—', 'Files kept in channels'],
                  ['Free without an account (tools)', '✓ No signup for PDFs', 'Often', '—', '—'],
                  ['Premium for status + bigger limits', '₹149 · Ultra ₹399, login-first', 'Per-tool pricing', 'Cosmetics', 'Per-seat pricing'],
                ].map(([need, wersely, pdf, social, corp]) => (
                  <tr key={need}>
                    <th scope="row" className="px-4 py-3 font-medium text-ink/75 sm:px-5">{need}</th>
                    <td className="bg-accent-soft/30 px-4 py-3 font-medium text-ink/80">{wersely}</td>
                    <td className="px-4 py-3 text-ink/55">{pdf}</td>
                    <td className="px-4 py-3 text-ink/55">{social}</td>
                    <td className="px-4 py-3 text-ink/55">{corp}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="border-t border-ink/5 px-4 py-3 text-[13px] leading-relaxed text-ink/50 sm:px-5">
            For Gen Z: characters, confessions, compliments and a daily puzzle.
            For corporate: PDF power, team roles/announcements/activity,
            moderation and 24-hour privacy — with no phone-number sharing.
            Made with <span className="heart" role="img" aria-label="love">❤️</span>
          </p>
        </div>
      </div>
    </section>
  );
}

type Review = {
  id: number; rating: number; text: string; status: string;
  username: string; verified: boolean; premium_tier: string | null;
  helpful_count: number; helpful_by_me: boolean; mine: boolean;
  created_at: number; updated_at: number; edited: boolean;
};
type ReviewsState = {
  count: number; average: number | null;
  distribution: Record<string, number>; reviews: Review[];
  my_review: Review | null; signed_in: boolean; note: string;
};

function Stars({ value, size = 'text-base' }: { value: number; size?: string }) {
  return (
    <span className={size} role="img" aria-label={`${value} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((star) => (
        <span key={star} aria-hidden className={star <= Math.round(value) ? 'text-gold' : 'text-ink/20'}>★</span>
      ))}
    </span>
  );
}

/** Real reviews only — fetched live, never seeded. Empty state is
 *  honest: no reviews yet means exactly that. */
function ReviewsSection() {
  const [data, setData] = useState<ReviewsState | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [rating, setRating] = useState(5);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const token = localStorage.getItem('wersely-social-token');

  const load = () => {
    fetch('/api/social/reviews?limit=6&sort=helpful', {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    }).then(async (r) => {
      if (!r.ok) throw new Error('reviews unavailable');
      return r.json();
    }).then((d) => {
      setData(d); setLoadError(false);
      if (d.my_review) { setRating(d.my_review.rating); setText(d.my_review.text); }
    }).catch(() => setLoadError(true));
  };
  useEffect(load, []);

  const act = async (path: string, init: RequestInit, done: string) => {
    setBusy(true); setMessage('');
    try {
      const r = await fetch(path, {
        ...init,
        headers: { 'Content-Type': 'application/json',
                   Authorization: `Bearer ${token}` },
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail || 'Something went wrong.');
      setMessage(d.message || done);
      load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Something went wrong.');
    } finally { setBusy(false); }
  };

  return (
    <section id="reviews" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-6 sm:px-5">
      <SectionHeading index="04" title="Reviews from real users"
        sub="One honest review per signed-in user — editable anytime. Wersely never seeds, buys or fakes reviews." />
      {loadError && (
        <p className="mt-5 rounded-2xl border border-amber-300/60 bg-amber-50 p-4 text-sm text-amber-900" role="status">
          Reviews could not be loaded right now — no rating is shown rather than an invented one.
        </p>
      )}
      {!data && !loadError && (
        <p className="mt-5 flex items-center gap-2 text-sm text-ink/50">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading real reviews…
        </p>
      )}
      {data && (
        <div className="mt-5 grid gap-4 lg:grid-cols-[0.85fr_1.15fr]">
          <div className="rounded-2xl border border-ink/5 bg-white p-5 shadow-card">
            {data.count === 0 ? (
              <>
                <p className="text-3xl" aria-hidden><span className="emoji-float inline-block">⭐</span></p>
                <h3 className="mt-2 font-display text-xl font-semibold tracking-tight">No reviews yet</h3>
                <p className="mt-1 text-sm leading-relaxed text-ink/55">
                  Nobody has reviewed Wersely yet — and we would rather show
                  you an honest empty space than fake five stars. Be the
                  first real review.
                </p>
              </>
            ) : (
              <>
                <p className="font-display text-4xl font-semibold">
                  {data.average?.toFixed(1)}<span className="text-lg text-ink/40"> / 5</span>
                </p>
                <Stars value={data.average || 0} size="text-xl" />
                <p className="mt-1 text-sm text-ink/55">
                  From {data.count} real {data.count === 1 ? 'review' : 'reviews'}
                </p>
                <div className="mt-4 space-y-1.5">
                  {[5, 4, 3, 2, 1].map((star) => {
                    const n = data.distribution[String(star)] || 0;
                    return (
                      <div key={star} className="flex items-center gap-2 text-xs text-ink/55">
                        <span className="w-6 font-semibold">{star}★</span>
                        <span className="h-2 flex-1 overflow-hidden rounded-full bg-ink/5">
                          <span className="block h-full rounded-full bg-gold"
                            style={{ width: `${data.count ? (n / data.count) * 100 : 0}%` }} />
                        </span>
                        <span className="w-6 text-right tabular-nums">{n}</span>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
            <p className="mt-4 text-[13px] leading-relaxed text-ink/50">{data.note}</p>

            {token ? (
              <form className="mt-5 border-t border-ink/5 pt-4"
                onSubmit={(e) => { e.preventDefault();
                  act('/api/social/reviews', { method: 'POST',
                    body: JSON.stringify({ rating, text }) },
                    'Thanks — your review is live.'); }}>
                <p className="text-sm font-semibold">
                  {data.my_review ? 'Your review (edit anytime)' : 'Write your review'}
                </p>
                {data.my_review?.status === 'hidden' && (
                  <p className="mt-1 text-[13px] text-amber-700">
                    Your review is hidden pending owner review after reports;
                    editing does not unhide it.
                  </p>
                )}
                <div className="mt-2 flex gap-1" role="radiogroup" aria-label="Your rating">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button key={star} type="button" role="radio"
                      aria-checked={rating === star}
                      aria-label={`${star} star${star > 1 ? 's' : ''}`}
                      onClick={() => setRating(star)}
                      className={`grid min-h-[44px] min-w-[44px] place-items-center rounded-full text-2xl transition active:scale-90 ${star <= rating ? 'text-gold' : 'text-ink/20 hover:text-gold/60'}`}>
                      ★
                    </button>
                  ))}
                </div>
                <label className="sr-only" htmlFor="review-text">Your review</label>
                <textarea id="review-text" value={text} maxLength={1000} rows={3}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="What did Wersely help you do? Honest words only — no links or personal details."
                  className="mt-2 w-full rounded-xl border border-ink/10 bg-paper p-3 text-sm outline-none focus:border-accent" />
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="submit" disabled={busy || text.trim().length < 3}
                    className="min-h-[44px] rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-paper transition hover:bg-accent active:scale-95 disabled:opacity-40">
                    {data.my_review ? 'Update review' : 'Post review'}
                  </button>
                  {data.my_review && (
                    <button type="button" disabled={busy}
                      onClick={() => act('/api/social/reviews/me',
                        { method: 'DELETE' }, 'Your review was deleted.')}
                      className="min-h-[44px] rounded-full border border-ink/10 bg-white px-5 py-2.5 text-sm font-semibold text-ink/70 transition hover:border-red-300 hover:text-red-600 active:scale-95">
                      Delete my review
                    </button>
                  )}
                </div>
              </form>
            ) : (
              <a href="#/friends"
                className="mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-paper transition hover:bg-accent active:scale-95">
                Create free login to review <ArrowRight className="h-4 w-4" />
              </a>
            )}
            {message && <p className="mt-3 text-sm text-ink/65" role="status">{message}</p>}
          </div>

          <div className="grid content-start gap-3">
            {data.reviews.length === 0 && (
              <div className="rounded-2xl border border-dashed border-ink/15 bg-white/80 p-6 text-center">
                <p className="text-3xl" aria-hidden><span className="emoji-wobble inline-block">💬</span></p>
                <p className="mt-2 font-semibold">This space is waiting for real words</p>
                <p className="mt-1 text-sm text-ink/55">
                  Try a tool, merge a PDF, chat with a friend — then tell
                  everyone honestly how it went.
                </p>
              </div>
            )}
            {data.reviews.map((review) => (
              <article key={review.id}
                className="rounded-2xl border border-ink/5 bg-white p-4 shadow-card">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span aria-hidden className="grid h-9 w-9 place-items-center rounded-full bg-accent-soft font-display font-semibold text-accent">
                    {review.username.slice(0, 1).toUpperCase()}
                  </span>
                  <p className="font-semibold tracking-tight">
                    {review.username}
                    {review.verified && (
                      <span className="ml-1.5 rounded-full bg-gold/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-ink/70">
                        {review.premium_tier === 'ultra' ? 'Ultra ✓' : 'Premium ✓'}
                      </span>
                    )}
                    {review.mine && <span className="ml-1.5 text-xs font-semibold text-accent">· you</span>}
                  </p>
                  <span className="ml-auto"><Stars value={review.rating} /></span>
                </div>
                <p className="mt-2.5 text-sm leading-relaxed text-ink/70">{review.text}</p>
                <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-ink/45">
                  <span>
                    {new Date(review.created_at * 1000).toLocaleDateString()}
                    {review.edited ? ' · edited' : ''}
                  </span>
                  {token && !review.mine && (
                    <>
                      <button type="button" disabled={busy}
                        onClick={() => act(`/api/social/reviews/${review.id}/helpful`,
                          { method: 'POST' }, 'Thanks for the feedback.')}
                        className={`min-h-[36px] rounded-full px-3 py-1.5 font-semibold transition active:scale-95 ${review.helpful_by_me ? 'bg-accent text-white' : 'border border-ink/10 bg-paper text-ink/65 hover:border-accent hover:text-accent'}`}>
                        👍 Helpful{review.helpful_count ? ` · ${review.helpful_count}` : ''}
                      </button>
                      <button type="button" disabled={busy}
                        onClick={() => act(`/api/social/reviews/${review.id}/report`,
                          { method: 'POST' }, 'Thanks — reported for owner review.')}
                        className="min-h-[36px] rounded-full px-3 py-1.5 font-semibold text-ink/50 transition hover:text-red-600 active:scale-95">
                        Report
                      </button>
                    </>
                  )}
                  {!token && review.helpful_count > 0 && (
                    <span>👍 {review.helpful_count} found this helpful</span>
                  )}
                </div>
              </article>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}


function Home() {
  const [drag, setDrag] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const recent: { tool: string; at: string }[] = useMemo(() => {
    try { return JSON.parse(localStorage.getItem('wersely-recent') || '[]'); } catch { return []; }
  }, []);
  const onDropFiles = (files: FileList | null) => {
    if (!files?.length) return;
    const first = files[0];
    const ext = first.name.split('.').pop()?.toLowerCase();
    if (ext === 'jpg' || ext === 'jpeg') window.location.hash = '#/tool/jpg-to-pdf';
    else if (ext === 'png') window.location.hash = '#/tool/png-to-pdf';
    else if (['docx', 'doc'].includes(ext || '')) window.location.hash = '#/tool/word-to-pdf';
    else if (['xlsx', 'xls'].includes(ext || '')) window.location.hash = '#/tool/excel-to-pdf';
    else if (['pptx', 'ppt'].includes(ext || '')) window.location.hash = '#/tool/powerpoint-to-pdf';
    else window.location.hash = files.length > 1 ? '#/tool/merge' : '#/tool/compress';
  };

  return (
    <main>
      {/* Wera AI coming-soon top strip — honest: concept only, not live */}
      <div className="bg-gradient-to-r from-violet-700 via-fuchsia-600 to-amber-500 text-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-x-3 gap-y-1 px-4 py-2 text-center text-[13px] font-medium sm:px-5">
          <span className="rounded-full bg-white/20 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider">Coming soon</span>
          <span>🤖 <strong>Wera AI coming soon</strong> — Ask Wera · summary · translate · write · resume · presentations · websites · posters · study helper</span>
          <a href="#/coming-soon" className="font-bold underline decoration-white/60 underline-offset-2 hover:decoration-white">
            See preview + Notify me →
          </a>
        </div>
      </div>
      {/* Hero — WebGL ink-flow shader */}
      <section className="relative overflow-hidden bg-ink text-paper">
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(70%_90%_at_78%_10%,rgba(193,95,60,0.38),transparent_60%),radial-gradient(50%_60%_at_12%_90%,rgba(201,162,39,0.22),transparent_60%),linear-gradient(160deg,#211812,#14100D_65%)]" />
        <Suspense fallback={null}><WebGLHero className="pointer-events-none absolute inset-0 h-full w-full" /></Suspense>
        <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-ink/70 to-transparent" />
        <div className="relative z-10 mx-auto grid max-w-6xl gap-6 px-4 pb-10 pt-10 sm:px-5 sm:pt-14 lg:grid-cols-[1.05fr_0.95fr] lg:items-center">
          <div>
            <p className="flex flex-wrap items-center gap-3 font-mono text-[11px] font-semibold uppercase tracking-[0.24em] text-paper/60">
              <span aria-hidden className="h-px w-10 bg-gold" />
              Privacy-first · No account needed
              <a href="#/coming-soon"
                className="rounded-full border border-fuchsia-300/40 bg-fuchsia-500/20 px-3 py-1 font-sans text-[11px] font-bold normal-case tracking-normal text-fuchsia-100 transition hover:bg-fuchsia-500/35">
                🤖 Ask Wera · Wera AI coming soon
              </a>
            </p>
            <h1 className="mt-4 font-display text-4xl font-semibold leading-[1.05] tracking-tight sm:text-6xl">
              Your Documents.
              <br />
              <span className="italic text-paper/90">Perfectly</span>{' '}
              <span className="bg-gradient-to-r from-[#E8B48C] via-paper to-gold bg-clip-text text-transparent">Handled.</span>
            </h1>
            <p className="mt-4 max-w-md text-base leading-relaxed text-paper/65">
              Everything you need to merge, compress, convert, organize, and manage PDFs. One simple workspace.
            </p>
            <div className="mt-9 flex flex-wrap gap-3">
              <a href="#/tools" className="rounded-lg bg-paper px-6 py-3 font-semibold text-ink transition hover:bg-white active:scale-[0.98]">Explore PDF Tools</a>
              <a href="#/tool/merge" className="rounded-lg border border-paper/25 px-6 py-3 font-semibold text-paper backdrop-blur transition hover:border-paper/60 hover:bg-paper/10 active:scale-[0.98]">Start Processing</a>
            </div>
            <dl className="mt-7 flex flex-wrap gap-5 border-t border-paper/15 pt-4 sm:gap-8">
              {[[String(TOOLS.length), 'working tools'], ['0', 'accounts needed'], ['1×', 'one-time downloads']].map(([n, label]) => (
                <div key={label}>
                  <dt className="sr-only">{label}</dt>
                  <dd className="font-display text-3xl font-semibold tabular-nums">{n}</dd>
                  <dd className="mt-1 text-xs uppercase tracking-widest text-paper/45">{label}</dd>
                </div>
              ))}
            </dl>
          </div>

          <GreetingPanel />
        </div>
      </section>

      {/* Drop zone + meme of the day */}
      <section className="mx-auto grid max-w-6xl gap-3 px-4 pt-6 sm:px-5 lg:grid-cols-[0.9fr_1.1fr]">
        <div
          role="button" tabIndex={0}
          aria-label="Drop a file to start"
          onClick={() => fileRef.current?.click()}
          onKeyDown={(e) => e.key === 'Enter' && fileRef.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); onDropFiles(e.dataTransfer.files); }}
          className={`cursor-pointer rounded-3xl border-2 border-dashed bg-white p-5 shadow-card transition duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${drag ? 'border-accent bg-accent-soft/60' : 'border-ink/15 hover:border-accent/50'}`}
        >
          <div className="flex items-center justify-between">
            <UploadCloud className="h-8 w-8 text-accent" />
            <span className="font-mono text-[11px] uppercase tracking-[0.2em] text-ink/40">Drop to begin</span>
          </div>
          <p className="mt-4 font-display text-2xl font-semibold tracking-tight">Drop a PDF, image or Office file</p>
          <p className="mt-1 text-[13px] leading-snug text-ink/55">
            We will take you to the right tool. Files are processed privately and deleted after download.
          </p>
          <span className="mt-5 inline-flex items-center gap-2 rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-paper">
            Choose files <ArrowRight className="h-4 w-4" />
          </span>
          <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => onDropFiles(e.target.files)} />
          {recent.length > 0 && (
            <p className="mt-4 text-xs text-ink/45">
              Recent activity (stored only in your browser):{' '}
              {recent.slice(0, 3).map((r) => toolById(r.tool)?.name || r.tool).join(' · ')}
            </p>
          )}
        </div>
        <MemeCard />
      </section>

      {/* Popular */}
      <section className="mx-auto max-w-6xl px-4 py-6 sm:px-5">
        <SectionHeading index="01" title="Popular tools" />
        <div className="mt-7 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {TOOLS.filter((t) => t.popular).slice(0, 8).map((t, i) => <ToolCard key={t.id} tool={t} index={i} />)}
        </div>
      </section>

      {/* What Wersely offers */}
      <section className="mx-auto max-w-6xl px-4 py-6 sm:px-5">
        <SectionHeading index="02" title="What Wersely offers"
          sub="Real PDF tools, a private-by-design workspace, and a little joy — free to start, no account needed." />
        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ['🧰', `${TOOLS.length} working PDF tools`, 'Organize, compress, convert, edit, secure, OCR, compare — each tool really processes your file.', '#/tools', 'Browse tools'],
            ['🔒', 'Privacy by architecture', 'Temporary processing, auto-delete, one-time download links. Documents are never kept or trained on.', '#/privacy', 'How privacy works'],
            ['🎴', 'Characters & ranks', 'Every 2 merges earns an original anime character for your collection and DP.', '#/characters', 'Meet the characters'],
            ['🤝', 'Friends, safely', 'Optional free Social profile, unlimited friends-only chat + group chat + voice calls (live), messages disappear after 24 hours, emojis + GIFs only, personal-data blocking. Video calls coming soon.', '#/friends', 'Open Friends'],
          ].map(([emoji, name, blurb, href, cta]) => (
            <a key={name} href={href} className="group rounded-2xl border border-ink/5 bg-white p-4 shadow-card transition duration-200 hover:-translate-y-0.5 hover:border-ink/20 hover:shadow-lift focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
              <p className="text-2xl" aria-hidden><span className="emoji-float inline-block">{emoji}</span></p>
              <h3 className="mt-2 font-semibold tracking-tight">{name}</h3>
              <p className="mt-1 text-[13px] leading-snug text-ink/55">{blurb}</p>
              <span className="mt-3 inline-flex items-center gap-1.5 text-[13px] font-semibold text-accent">{cta}<ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" /></span>
            </a>
          ))}
        </div>
      </section>

      <WhyDifferentSection />

      <HomePaidPlansSection />

      <ReviewsSection />

      {/* Coming soon teaser */}
      <section className="mx-auto max-w-6xl px-4 py-6 sm:px-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <SectionHeading index="05" title="Coming soon" sub="An honest roadmap — no fake buttons." />
          <a href="#/coming-soon" className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-semibold text-accent hover:underline">
            See the roadmap <ArrowRight className="h-4 w-4" />
          </a>
        </div>
        <a href="#/friends" className="mt-5 flex flex-wrap items-center gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4 shadow-card transition hover:border-emerald-500/60">
          <span className="rounded-full bg-emerald-600 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-white">Live now</span>
          <span className="font-semibold tracking-tight">🤝 Friends &amp; Chat</span>
          <span className="text-sm text-ink/60">Free Social profile, unlimited chat + group chat + voice calls (live), emoji picker, animated DP characters, reactions, listen-together, streaks/coins/puzzle, anonymous questions/compliments/confessions, teams — open it today. Video calls are coming soon.</span>
        </a>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[['🤖','Ask Wera (Wera AI)'],['📹','Video calls'],['⭕','Stories'],['📸','PDF scanner']].map(([emoji,name]) => (
            <a key={name} href="#/coming-soon" className="relative rounded-2xl border border-dashed border-ink/15 bg-white/80 p-4 shadow-card transition hover:border-accent/50">
              <span className="absolute right-3 top-3 rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-accent">Soon</span>
              <p className="text-2xl" aria-hidden><span className="emoji-float inline-block">{emoji}</span></p>
              <h3 className="mt-2 font-semibold tracking-tight">{name}</h3>
            </a>
          ))}
        </div>
      </section>

      <FaqSection />
    </main>
  );
}


function ToolsPage() {
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState<string>('All');
  const filtered = TOOLS.filter((t) =>
    (cat === 'All' || t.category === cat) &&
    (!query || `${t.name} ${t.blurb} ${t.category}`.toLowerCase().includes(query.toLowerCase())));
  return (
    <PageShell wide trail={[['Home', '#/'], ['Tools']]} title="All PDF tools"
      sub={`${TOOLS.length} working tools — each one really processes your file. Free to start, no account, no forced watermark.`}>
      <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by category">
          {['All', ...CATEGORIES].map((c) => (
            <button key={c} type="button" aria-pressed={cat === c} onClick={() => setCat(c)}
              className={`min-h-[44px] rounded-full px-3.5 py-2 text-[13px] font-semibold transition active:scale-95 ${cat === c ? 'bg-ink text-paper' : 'border border-ink/10 bg-white text-ink/65 shadow-card hover:border-accent hover:text-accent'}`}>
              {c}
            </button>
          ))}
        </div>
        <label className="relative w-full sm:w-auto">
          <span className="sr-only">Search tools</span>
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink/35" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search tools…"
            className="w-full rounded-full border border-ink/10 bg-white py-2.5 pl-10 pr-4 text-sm shadow-card outline-none focus:border-accent sm:w-72" />
        </label>
      </div>
      {/* Directory */}
      <div className="mt-6">
        {CATEGORIES.map((cat) => {
          const tools = filtered.filter((t) => t.category === cat);
          if (!tools.length) return null;
          return (
            <div key={cat} className="mt-7">
              <h3 className="text-xs font-bold uppercase tracking-[0.18em] text-ink/40">{cat}</h3>
              <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {tools.map((t, i) => <ToolCard key={t.id} tool={t} index={i} />)}
              </div>
            </div>
          );
        })}
        {filtered.length === 0 && <p className="mt-10 text-center text-ink/50">No tools match “{query}”.</p>}
      </div>

      {filtered.length === 0 && (
        <div className="mt-10 rounded-2xl border border-dashed border-ink/15 bg-white p-8 text-center">
          <p className="text-3xl" aria-hidden><span className="emoji-wobble inline-block">🔍</span></p>
          <p className="mt-2 font-semibold">No tools match “{query}”</p>
          <p className="mt-1 text-sm text-ink/55">Try a shorter word, or browse every category.</p>
          <button type="button" onClick={() => { setQuery(''); setCat('All'); }}
            className="mt-4 min-h-[44px] rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-paper transition hover:bg-accent active:scale-95">
            Clear search
          </button>
        </div>
      )}
    </PageShell>
  );
}

function CharactersPage() {
  return (
    <main className="page-in">
      <div className="mx-auto max-w-6xl px-4 pt-6 sm:px-5">
        <Breadcrumbs trail={[['Home', '#/'], ['Characters']]} />
      </div>
      <Suspense fallback={<p className="mx-auto max-w-6xl px-5 py-16 text-center text-ink/55">Loading characters…</p>}>
        <CollectionSection />
      </Suspense>
    </main>
  );
}

function PricingPage() {
  const billing = useBillingPlans();
  const { plans, configured, testMode, myTier, until } = billing;
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [invoices, setInvoices] = useState<{ id: number; tier: string; amount_inr: number; status: string; receipt_no: string; razorpay_payment_id: string | null; created_at: number }[]>([]);
  const signedIn = Boolean(localStorage.getItem('wersely-social-token'));

  const loadInvoices = () => {
    const token = localStorage.getItem('wersely-social-token');
    if (!token) { setInvoices([]); return; }
    fetch('/api/social/billing/invoices', {
      headers: { Authorization: `Bearer ${token}` },
    }).then((r) => r.json()).then((d) => setInvoices(d.invoices || []))
      .catch(() => setInvoices([]));
  };
  const load = () => { billing.reload(); loadInvoices(); };
  useEffect(loadInvoices, []);

  const pay = async (tier: string) => {
    const token = localStorage.getItem('wersely-social-token');
    if (!token) {
      setNotice('Create your free Wersely login first (Friends page), sign in, then choose a plan — it attaches to your username.');
      return;
    }
    if (!configured) {
      setNotice('Checkout is coming soon and not live yet — Razorpay keys are not configured, so no payment was taken.');
      return;
    }
    setBusy(tier); setNotice('');
    try {
      const res = await fetch('/api/social/billing/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ tier }),
      });
      const order = await res.json();
      if (!res.ok) throw new Error(order.detail || 'Could not start checkout.');
      await new Promise<void>((resolve, reject) => {
        if ((window as unknown as { Razorpay?: unknown }).Razorpay) { resolve(); return; }
        const script = document.createElement('script');
        script.src = 'https://checkout.razorpay.com/v1/checkout.js';
        script.onload = () => resolve();
        script.onerror = () => reject(new Error('Could not load Razorpay Checkout. Check your connection and retry — no charge was made.'));
        document.body.appendChild(script);
      });
      const RazorpayCtor = (window as unknown as {
        Razorpay: new (opts: Record<string, unknown>) => { open: () => void };
      }).Razorpay;
      const checkout = new RazorpayCtor({
        key: order.key_id,
        amount: order.amount,
        currency: order.currency,
        name: order.name,
        description: order.description,
        order_id: order.order_id,
        prefill: order.prefill,
        theme: { color: '#e4572e' },
        modal: { ondismiss: () => { setBusy(''); setNotice('Checkout closed — no charge was made.'); } },
        handler: async (resp: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
          try {
            const vres = await fetch('/api/social/billing/verify', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify(resp),
            });
            const v = await vres.json();
            if (!vres.ok) throw new Error(v.detail || 'Verification failed.');
            setNotice(`🎉 ${v.tier === 'ultra' ? 'Ultra' : 'Premium'} is active on your account. Verified badge + premium DP frame unlocked!`);
            load();
          } catch (e) {
            setNotice(e instanceof Error ? e.message : 'Verification failed.');
          } finally { setBusy(''); }
        },
      });
      checkout.open();
    } catch (e) {
      setBusy('');
      setNotice(e instanceof Error ? e.message : 'Checkout failed — no charge was made.');
    }
  };

  const cancel = async () => {
    const token = localStorage.getItem('wersely-social-token');
    if (!token) return;
    const res = await fetch('/api/social/billing/cancel', {
      method: 'POST', headers: { Authorization: `Bearer ${token}` },
    });
    const d = await res.json().catch(() => ({}));
    setNotice(d.message || d.detail || 'Done.');
    load();
  };

  const planCard = (tier: 'premium' | 'ultra', blurb: string, features: string[], highlight: boolean) => {
    const plan = plans.find((p) => p.tier === tier);
    const price = plan?.price_inr ?? (tier === 'ultra' ? 399 : 149);
    const days = plan?.days ?? 30;
    const status = checkoutStatusCopy(billing);
    const ctaClass = 'mt-7 block min-h-[44px] w-full rounded-full bg-ink py-2.5 text-center text-sm font-semibold text-paper transition hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50';
    return (
      <div className={`relative rounded-2xl border p-5 shadow-card ${highlight ? 'border-accent/40 bg-accent-soft/40' : 'border-ink/5 bg-white'}`}>
        <span className={`absolute right-4 top-4 max-w-[150px] rounded-full px-2.5 py-1 text-center text-[10px] font-bold uppercase leading-tight tracking-wide ${status.badgeTone}`}>
          {status.badge}
        </span>
        <p className="pr-28 font-semibold">{tier === 'ultra' ? 'Ultra 👑' : 'Premium ⭐'}</p>
        <p className="mt-1 text-sm text-ink/55">{blurb}</p>
        <p className="mt-2 font-display text-3xl font-semibold">₹{price}<span className="text-base font-normal text-ink/45"> / {days} days</span></p>
        <p className="mt-1 text-xs font-semibold text-accent">Free Wersely login required</p>
        <ul className="mt-5 space-y-2.5 text-sm text-ink/65">
          {features.map((f) => <li key={f} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" />{f}</li>)}
        </ul>
        {!signedIn ? (
          <a href="#/friends" className={ctaClass}>Create free login first</a>
        ) : (
          <button type="button" disabled={busy === tier || billing.loading || !configured}
            onClick={() => pay(tier)}
            className={ctaClass}>
            {busy === tier
              ? 'Opening Razorpay…'
              : billing.loading
                ? 'Checking checkout…'
                : !configured
                  ? 'Checkout coming soon'
                  : testMode
                    ? `Test checkout · ${tier === 'ultra' ? 'Ultra' : 'Premium'}`
                    : myTier === tier
                      ? `Extend ${days} days`
                      : `Get ${tier === 'ultra' ? 'Ultra' : 'Premium'} · UPI / Cards`}
          </button>
        )}
      </div>
    );
  };

  return (
    <main className="page-in">
      <div className="mx-auto max-w-6xl px-4 pt-6 sm:px-5">
        <Breadcrumbs trail={[['Home', '#/'], ['Pricing']]} />
      </div>
      <section id="pricing" className="mx-auto max-w-6xl scroll-mt-20 px-4 pb-10 sm:px-5">
        <h2 className="text-center font-display text-3xl font-semibold tracking-tight">Simple, honest pricing</h2>
        <p className="mx-auto mt-3 max-w-2xl text-center text-ink/55">
          Core PDF tools and Friends &amp; Chat stay free. Premium/Ultra are optional
          and require a free Wersely login first, so the plan attaches to your username.
          When checkout opens, payment is via Razorpay (UPI, cards, netbanking, wallets) —
          one-time monthly purchase, no auto-debit.
        </p>
        <div className="mx-auto mt-5 max-w-3xl">
          <CheckoutStatusBanner billing={billing} />
        </div>
        {myTier && (
          <p className="mx-auto mt-4 max-w-xl rounded-2xl bg-accent-soft px-4 py-3 text-center text-sm font-medium">
            ✓ You are {myTier === 'ultra' ? 'Ultra' : 'Premium'}
            {until ? ` until ${new Date(until * 1000).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}.
            {' '}<button type="button" onClick={cancel} className="underline">Cancel renewal</button>
          </p>
        )}
        {notice && <p className="mx-auto mt-4 max-w-xl rounded-2xl bg-white px-4 py-3 text-center text-sm shadow-card" role="status">{notice}</p>}
        <div className="mt-5">
          <PaidLoginSteps signedIn={signedIn} checkoutLive={billing.checkoutLive} />
        </div>
        <div className="mt-6 grid gap-3 md:grid-cols-3">
          <div className="rounded-2xl border border-ink/5 bg-white p-5 shadow-card">
            <p className="font-semibold">Free</p>
            <p className="mt-1 text-sm text-ink/55">Everything essential, forever.</p>
            <p className="mt-2 font-display text-3xl font-semibold">₹0<span className="text-base font-normal text-ink/45"> / forever</span></p>
            <ul className="mt-5 space-y-2.5 text-sm text-ink/65">
              {['All core PDF tools', 'Friends, chat, voice & group chat', 'Characters, coins & daily puzzle', 'No forced watermark', 'No account needed for tools'].map((f) => (
                <li key={f} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" />{f}</li>
              ))}
            </ul>
            <a href="#/tools" className="mt-7 block rounded-full border border-ink/10 bg-white py-2.5 text-center text-sm font-semibold text-ink/70">Start free</a>
          </div>
          {planCard('premium', 'Status, comfort and bigger social limits.', [
            'Everything in Free',
            'Verified Premium badge ✓',
            'Premium animated DP frame',
            '2× Wersely coins on activity',
            '40 groups owned · 100 members · 10 teams',
          ], true)}
          {planCard('ultra', 'The golden treatment for Wersely regulars.', [
            'Everything in Premium',
            'Ultra gold verified badge ✓',
            'Golden animated DP frame',
            '2× Wersely coins on activity',
            '40 groups owned · 100 members · 10 teams',
            '🤖 Wera AI positioned for Ultra at launch (coming soon — not live, not included today)',
          ], false)}
        </div>

        <div className="mt-6">
          <PlanComparisonTable billing={billing} />
        </div>

        <div className="mx-auto mt-8 max-w-3xl rounded-2xl border border-ink/5 bg-white p-5 text-sm leading-relaxed text-ink/65 shadow-card">
          <h3 className="font-display text-lg font-semibold text-ink">Refund &amp; cancellation policy</h3>
          <ul className="mt-3 list-disc space-y-1.5 pl-5">
            <li>One-time monthly purchase (30 days). Wersely never auto-debits — renew only when you choose.</li>
            <li>Cancel renewal anytime above; your plan stays active until its expiry date.</li>
            <li>Duplicate charges, or money deducted but plan not activated: contact support with your Razorpay payment id — we will activate your plan or refund in full.</li>
            <li>Failed payments where money was debited are auto-refunded by Razorpay/your bank, usually within 5–7 business days.</li>
            <li>An activated plan is generally non-refundable for the period used, except where consumer law requires otherwise.</li>
            <li>Payments are processed by Razorpay; Wersely never sees or stores your card/UPI credentials.</li>
          </ul>
        </div>

        {invoices.length > 0 && (
          <div className="mx-auto mt-6 max-w-3xl rounded-2xl border border-ink/5 bg-white p-5 shadow-card">
            <h3 className="font-display text-lg font-semibold">Your receipts</h3>
            <ul className="mt-3 divide-y divide-ink/5 text-sm">
              {invoices.map((inv) => (
                <li key={inv.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <span>{inv.tier === 'ultra' ? 'Ultra' : 'Premium'} · ₹{inv.amount_inr} · {new Date(inv.created_at * 1000).toLocaleDateString('en-IN')}</span>
                  <span className="text-ink/50">{inv.receipt_no}{inv.razorpay_payment_id ? ` · ${inv.razorpay_payment_id}` : ''}</span>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${inv.status === 'paid' ? 'bg-green-100 text-green-700' : 'bg-ink/5 text-ink/50'}`}>{inv.status}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
      <FaqSection />
    </main>
  );
}

function AboutPage() {
  return (
    <main className="page-in">
      <div className="mx-auto max-w-6xl px-4 pt-6 sm:px-5">
        <Breadcrumbs trail={[['Home', '#/'], ['Why Wersely']]} />
        <h1 className="mt-3 font-display text-3xl font-semibold tracking-tight sm:text-4xl">What Wersely actually offers</h1>
        <p className="mt-2 max-w-2xl leading-relaxed text-ink/60">
          A premium, privacy-first PDF workspace: {TOOLS.length} tools that really process your files,
          honest labels where a conversion is text-based or needs a server engine, and a warm,
          personal layer — greetings, festivals, characters and safe friends — that never gets in
          the way of getting documents done.
        </p>
      </div>
      {/* Why + privacy */}
      <section id="why" className="scroll-mt-20 border-y border-ink/5 bg-white">
        <div className="mx-auto grid max-w-6xl gap-6 px-4 py-10 sm:px-5 md:grid-cols-2">
          <div>
            <h2 className="font-display text-3xl font-semibold tracking-tight">Why choose Wersely</h2>
            <ul className="mt-6 space-y-4 text-ink/65">
              {[
                ['Drag, drop, done', 'Merge and image tools use drag-to-reorder cards — you set exactly which file comes first.'],
                ['Honest results', 'Real before/after file sizes, clear labels on text-based conversions, no fake success screens.'],
                ['Made to make you smile', 'Daily greetings, festival wishes for your region, mood check-ins, memes, stickers and ranks.'],
                ['Safe social, optional', 'Friends & Chat with consent-based handle exchange and server-side safety blocking.'],
                ['No forced watermark', 'Free output is your output — clean and unbranded.'],
              ].map(([h, b]) => (
                <li key={h} className="flex gap-3">
                  <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-accent-soft text-accent"><Check className="h-3.5 w-3.5" /></span>
                  <span><strong className="text-ink">{h}.</strong> {b}</span>
                </li>
              ))}
            </ul>
          </div>
          <div id="privacy" className="scroll-mt-24 rounded-2xl bg-ink p-5 text-paper sm:p-6">
            <ShieldCheck className="h-8 w-8 text-gold" />
            <h2 className="mt-4 font-display text-3xl font-semibold tracking-tight">Privacy, by architecture</h2>
            <ul className="mt-5 space-y-3 text-paper/70">
              <li>No account required for core tools.</li>
              <li>Private temporary processing; files auto-delete after your download.</li>
              <li>One-time download links that expire within minutes.</li>
              <li>Your documents are never used for training, and never kept as an archive.</li>
              <li>Chat safety blocks phone/personal/financial/ID details before delivery, and messages disappear after 24 hours.</li>
              <li>Your greeting, mood, stickers and wallpaper live in your browser’s local storage.</li>
            </ul>
          </div>
        </div>
      </section>

      {/* How it works */}
      <section className="mx-auto max-w-6xl px-4 py-10 sm:px-5">
        <h2 className="text-center font-display text-3xl font-semibold tracking-tight">How it works</h2>
        <div className="mt-6 grid gap-3 md:grid-cols-3">
          {[
            ['1 · Upload', 'Drag and drop, or pick files from your device.'],
            ['2 · Configure', 'Choose pages, quality, passwords — only what the tool needs.'],
            ['3 · Download', 'Get your result through a private, one-time link.'],
          ].map(([h, b]) => (
            <div key={h} className="rounded-2xl border border-ink/5 bg-white p-4 shadow-card">
              <p className="font-semibold">{h}</p><p className="mt-2 text-sm text-ink/55">{b}</p>
            </div>
          ))}
        </div>
      </section>

      {/* What makes Wersely different */}
      <section id="different" className="mx-auto max-w-6xl scroll-mt-20 px-4 pb-10 sm:px-5">
        <SectionHeading index="03" title="What makes Wersely different"
          sub="Serious PDF power, with a heartbeat — built for corporate desks and Gen Z alike." />
        <div className="mt-7 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ['🧲', 'Drag-to-reorder merge', 'Cards with thumbnails and order badges — drag files yourself, badge 1 merges first.'],
            ['🌌', 'Aurora & Ink Flow themes', 'Aurora WebGL by default, Ink Flow if you prefer, or add your own wallpaper.'],
            ['🎉', 'Festivals & greetings', 'Short daily greetings and festival wishes for your region — Diwali to Thanksgiving, 2026–2036.'],
            ['😊', 'Mood check-ins', 'Tell Wersely your mood; the greeting, emoji and colours gently adapt.'],
            ['🎴', 'Stickers, DP & ranks', 'Every 2 merges unlocks an original anime sticker. Set it as DP, climb the ranks.'],
            ['😂', 'Corporate memes', '2,000 original safe-for-work meme messages — a subtle “Need a smile?” when you want one.'],
            ['🤝', 'Friends, safely', 'Unlimited chat after requests are accepted, messages disappear after 24 hours, consent-based social exchange, and personal-data blocking.'],
            ['🔒', 'Privacy first', 'No account for tools, temporary processing, one-time downloads, honest labels everywhere.'],
          ].map(([emoji, name, blurb]) => (
            <div key={name} className="rounded-2xl border border-ink/5 bg-white p-5 shadow-card transition duration-200 hover:-translate-y-0.5 hover:shadow-lift">
              <p className="text-3xl" aria-hidden>
                <span className="emoji-float inline-block">{emoji}</span>
              </p>
              <h3 className="mt-3 font-semibold tracking-tight">{name}</h3>
              <p className="mt-1 text-[13px] leading-snug text-ink/55">{blurb}</p>
            </div>
          ))}
        </div>
        <p className="mt-5 text-sm text-ink/55">
          Corporate calm or Gen Z energy — flip the vibe toggle in your greeting panel.
          Either way, finishing any tool earns a celebration. <span className="emoji-bounce inline-block" aria-hidden>🥳</span>
        </p>
      </section>

      <FaqSection />
    </main>
  );
}

function ConceptPreview({ kind }: { kind: string }) {
  // Original CSS animated mockup loops — concept previews only, no
  // external or copyrighted video, and the features are not live yet.
  if (kind === 'video-calls') {
    return (
      <div aria-hidden className="relative h-40 overflow-hidden rounded-2xl bg-gradient-to-br from-violet-500 via-fuchsia-500 to-amber-400">
        <div className="concept-float absolute left-1/2 top-5 -translate-x-1/2 text-center">
          <span className="concept-ring grid h-16 w-16 place-items-center rounded-full bg-white/90 text-3xl">😊</span>
          <p className="mt-1 text-xs font-bold text-white drop-shadow">Friend · HD</p>
        </div>
        <span className="absolute bottom-3 right-3 grid h-12 w-12 place-items-center rounded-xl bg-white/85 text-xl shadow">🙂</span>
        <span className="absolute bottom-3 left-3 flex gap-1.5">
          <span className="grid h-9 w-9 place-items-center rounded-full bg-white/90">🎤</span>
          <span className="grid h-9 w-9 place-items-center rounded-full bg-red-500 text-white">📞</span>
          <span className="grid h-9 w-9 place-items-center rounded-full bg-white/90">📷</span>
        </span>
      </div>
    );
  }
  if (kind.startsWith('wera-')) {
    const label = kind === 'wera-summary' ? 'Wera summary in seconds'
      : kind === 'wera-translate' ? 'Wera translate · Hindi ⇄ English'
      : kind === 'wera-write' ? 'Wera write & rewrite'
      : kind === 'wera-resume' ? 'Wera resume maker'
      : kind === 'wera-presentation' ? 'Wera presentation maker'
      : kind === 'wera-website' ? 'Wera website builder'
      : kind === 'wera-poster' ? 'Wera poster & image maker'
      : kind === 'wera-study' ? 'Wera study helper'
      : 'Ask Wera about this PDF';
    return (
      <div aria-hidden className="relative h-40 overflow-hidden rounded-2xl bg-gradient-to-br from-violet-700 via-fuchsia-600 to-amber-400 p-3">
        <div className="concept-float mx-auto w-fit rounded-full bg-white/90 px-3 py-1 text-xs font-bold text-violet-800 shadow">
          🤖 {label}
        </div>
        <div className="mx-auto mt-3 max-w-[240px] space-y-1.5">
          <p className="ml-auto w-fit rounded-2xl rounded-br-sm bg-white px-3 py-1.5 text-xs font-medium text-ink shadow">
            Wera, help me with this…
          </p>
          <p className="w-fit rounded-2xl rounded-bl-sm bg-ink/80 px-3 py-1.5 text-xs text-paper shadow">
            <span className="concept-progress inline-block">✨ Answer with page references…</span>
          </p>
        </div>
        <p className="absolute bottom-2 left-0 right-0 text-center text-[11px] font-bold text-white drop-shadow">
          Concept preview — Wera AI not live yet
        </p>
      </div>
    );
  }
  if (kind === 'stories') {
    return (
      <div aria-hidden className="relative h-40 overflow-hidden rounded-2xl bg-gradient-to-br from-amber-300 via-rose-400 to-violet-600">
        <div className="absolute left-3 right-3 top-3 h-1.5 overflow-hidden rounded-full bg-white/35">
          <div className="concept-progress h-full rounded-full bg-white" />
        </div>
        <span className="absolute left-3 top-6 grid h-10 w-10 place-items-center rounded-full bg-white/90 ring-2 ring-amber-300">🎴</span>
        <span className="concept-float absolute bottom-8 left-1/2 -translate-x-1/2 text-5xl">🏔️</span>
        <p className="absolute bottom-3 left-0 right-0 text-center text-xs font-bold text-white drop-shadow">
          Mountain day ✨ · disappears in 24h
        </p>
      </div>
    );
  }
  return (
    <div aria-hidden className="relative h-40 overflow-hidden rounded-2xl bg-gradient-to-br from-emerald-100 to-teal-200">
      <div className="absolute left-1/2 top-4 h-32 w-24 -translate-x-1/2 rotate-[-3deg] rounded-md bg-white p-2 shadow-lift">
        <div className="h-2 w-3/4 rounded bg-ink/20" />
        <div className="mt-1.5 h-1.5 rounded bg-ink/10" />
        <div className="mt-1 h-1.5 rounded bg-ink/10" />
        <div className="mt-1 h-1.5 w-2/3 rounded bg-ink/10" />
        <p className="mt-2 text-center text-lg">📄</p>
      </div>
      <div className="concept-scanline absolute left-4 right-4 h-1 rounded bg-emerald-500 shadow-[0_0_12px_rgba(16,185,129,.9)]" />
      <p className="absolute bottom-2 left-0 right-0 text-center text-xs font-bold text-emerald-900">
        Scan → auto-crop → PDF
      </p>
    </div>
  );
}

function NotifyMeButton({ featureId }: { featureId: string }) {
  const [count, setCount] = useState<number | null>(null);
  const [done, setDone] = useState(
    () => localStorage.getItem(`wersely-notify-${featureId}`) === '1');
  useEffect(() => {
    fetch('/api/social/coming-soon/interest')
      .then((r) => r.json())
      .then((d) => {
        const f = (d.features || []).find(
          (x: { id: string }) => x.id === featureId);
        if (f) setCount(f.interest);
      })
      .catch(() => {});
  }, [featureId]);
  const notify = async () => {
    let deviceId = localStorage.getItem('wersely-device-id');
    if (!deviceId) {
      deviceId = `dev-${Math.random().toString(36).slice(2)}-${Date.now()}`;
      localStorage.setItem('wersely-device-id', deviceId);
    }
    const token = localStorage.getItem('wersely-social-token');
    try {
      const res = await fetch('/api/social/coming-soon/interest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ feature_id: featureId,
          device_id: deviceId }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok) {
        setCount(d.interest);
        setDone(true);
        localStorage.setItem(`wersely-notify-${featureId}`, '1');
      }
    } catch { /* interest is best-effort */ }
  };
  return (
    <button type="button" onClick={notify} disabled={done}
      className="mt-3 inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-ink px-4 py-2 text-xs font-semibold text-paper transition hover:bg-accent active:scale-95 disabled:opacity-70">
      {done ? '✓ You’re on the list' : '🔔 Notify me'}
      {count !== null && count > 0 && (
        <span className="rounded-full bg-white/20 px-2 py-0.5">{count} interested</span>
      )}
    </button>
  );
}

function ComingSoonPage() {
  const previews: Array<[string, string, string, string]> = [
    ['wera-ask-pdf', '🤖', 'Ask Wera (your PDF)',
      'Wera AI coming soon (concept preview only — not live yet). Chat with your document and get answers with page references. Documents are never used for training. Positioned for Ultra at launch.'],
    ['wera-summary', '✨', 'Wera summary',
      'Coming soon (concept preview only — not live yet). Key points, action items and deadlines from long PDFs in seconds.'],
    ['wera-translate', '🌐', 'Wera translate',
      'Coming soon (concept preview only — not live yet). Translate PDF text between Hindi, English and more, layout-aware.'],
    ['wera-write', '✍️', 'Wera write & rewrite',
      'Coming soon (concept preview only — not live yet). Draft, polish and rewrite letters, essays and posts in your tone.'],
    ['wera-resume', '🧑‍💼', 'Wera resume maker',
      'Coming soon (concept preview only — not live yet). Turn your experience into a clean, ATS-friendly resume PDF.'],
    ['wera-presentation', '📊', 'Wera presentation maker',
      'Coming soon (concept preview only — not live yet). Prompt to slides: outline, design and speaker notes.'],
    ['wera-website', '🌍', 'Wera website builder',
      'Coming soon (concept preview only — not live yet). Describe it in a prompt, Wera drafts your website.'],
    ['wera-poster', '🎨', 'Wera poster & image maker',
      'Coming soon (concept preview only — not live yet). Posters and images from a prompt, sized for print and social.'],
    ['wera-study', '📚', 'Wera study helper',
      'Coming soon (concept preview only — not live yet). Explain topics, make notes and practice questions from your PDFs.'],
    ['video-calls', '📹', 'Video calls',
      'Coming soon (concept preview only — not live yet). Face-to-face with accepted friends, same safety rules as live voice calls.'],
    ['stories', '⭕', 'Stories / status',
      'DP ring, status and moments that disappear in 24 hours.'],
    ['pdf-scanner', '📸', 'PDF scanner',
      'Phone camera to clean PDF with auto-crop and straightening.'],
  ];
  const more: Array<[string, string, string, string]> = [
    ['mobile-apps', '📱', 'Mobile apps', 'Wersely for iOS and Android, same tools, same stickers.'],
    ['cloud-import', '☁️', 'Cloud import', 'Pull files straight from Drive, Dropbox and OneDrive.'],
    ['e-signatures', '✍️', 'E-signatures', 'Send a PDF, get it signed, keep the audit trail.'],
    ['sticker-trading', '🎴', 'Sticker trading', 'Swap duplicate mascots with your Wersely friends.'],
    ['merge-leagues', '🏆', 'Merge leagues', 'Friendly weekly ranks with friends from any region.'],
    ['more-languages', '🌐', 'More languages', 'Hindi, Spanish and more — greetings included.'],
    ['private-vault', '🔒', 'Private vault', 'End-to-end encrypted document storage, opt-in only.'],
  ];
  return (
    <main className="page-in">
      <div className="mx-auto max-w-6xl px-4 pt-6 sm:px-5">
        <Breadcrumbs trail={[['Home', '#/'], ['Coming soon']]} />
      </div>
      <section id="coming-soon" className="mx-auto max-w-6xl scroll-mt-20 px-4 pb-10 sm:px-5">
        <SectionHeading index="04" title="Coming soon" sub="Animated concept previews of what we are building next — honest roadmap, no fake buttons." />
        <a href="#/friends" className="mt-6 flex flex-wrap items-center gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-5 shadow-card transition hover:border-emerald-500/60">
          <span className="rounded-full bg-emerald-600 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-white">Live now</span>
          <span className="font-semibold tracking-tight">🤝 Friends &amp; Chat is already live</span>
          <span className="text-sm text-ink/60">Not coming soon — chat, group chat, voice calls, emoji picker, animated DPs, reactions, listen-together, streaks/coins/puzzle, anonymous questions/compliments/confessions and team workspaces are live today. Wera AI and video calls below are coming soon — concept previews only, not live yet.</span>
        </a>
        <div className="mt-7 grid gap-4 sm:grid-cols-2">
          {previews.map(([id, emoji, name, blurb]) => (
            <article key={id} className="overflow-hidden rounded-3xl border border-dashed border-ink/15 bg-white/80 p-4 shadow-card">
              <ConceptPreview kind={id} />
              <div className="mt-3 flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-semibold tracking-tight">{emoji} {name}</h3>
                  <p className="mt-1 text-[13px] leading-snug text-ink/55">{blurb}</p>
                </div>
                <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-accent">
                  Concept preview
                </span>
              </div>
              <p className="mt-1 text-[11px] text-ink/40">
                Animated mockup made by Wersely — not real footage, feature not live yet.
              </p>
              <NotifyMeButton featureId={id} />
            </article>
          ))}
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {more.map(([id, emoji, name, blurb]) => (
            <div key={id} className="relative overflow-hidden rounded-2xl border border-dashed border-ink/15 bg-white/80 p-5 shadow-card">
              <span className="absolute right-4 top-4 rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-accent">Soon</span>
              <p className="text-2xl" aria-hidden><span className="emoji-float inline-block">{emoji}</span></p>
              <h3 className="mt-3 font-semibold tracking-tight">{name}</h3>
              <p className="mt-1 text-[13px] leading-snug text-ink/55">{blurb}</p>
              <NotifyMeButton featureId={id} />
            </div>
          ))}
        </div>
        <p className="mt-5 text-sm text-ink/55">
          Also live now: the <button type="button" onClick={openBackgroundStudio} className="font-semibold text-accent hover:underline">Background Studio</button> themes (Aurora &amp; Ink Flow, plus your own wallpaper).
        </p>
      </section>
    </main>
  );
}
function LegalPage({ kind }: { kind: 'terms' | 'privacy' | 'rules' }) {
  const meta = {
    terms: ['Terms & Conditions', 'Plain-language terms for Wersely tools and Wersely Social.'],
    privacy: ['Privacy', 'What Wersely stores, what it never stores, and how deletion works.'],
    rules: ['Community Rules', 'How Friends & Chat stays kind and safe for everyone.'],
  }[kind];
  return (
    <PageShell trail={[['Home', '#/'], [meta[0]]]} title={meta[0]} sub={meta[1]}>
      <nav aria-label="Legal pages" className="mt-5 flex flex-wrap gap-1.5">
        {([['rules', 'Community Rules'], ['terms', 'Terms'], ['privacy', 'Privacy']] as const).map(([k, label]) => (
          <a key={k} href={`#/${k}`} aria-current={kind === k ? 'page' : undefined}
            className={`inline-flex min-h-[44px] items-center rounded-full px-4 py-2 text-sm font-semibold transition ${kind === k ? 'bg-ink text-paper' : 'border border-ink/10 bg-white text-ink/65 shadow-card hover:border-accent hover:text-accent'}`}>
            {label}
          </a>
        ))}
      </nav>
      {kind === 'rules' && <RulesSection />}
      {kind === 'terms' && <><TermsSection /><CopyrightSection /></>}
      {kind === 'privacy' && <PrivacySection />}
    </PageShell>
  );
}

function NotFoundPage() {
  return (
    <PageShell trail={[['Home', '#/'], ['Not found']]} title="That page wandered off">
      <p className="mt-3 text-ink/60">The link may be old, or the page moved in our reorganisation.</p>
      <div className="mt-6 flex flex-wrap gap-3">
        <a href="#/" className="inline-flex min-h-[44px] items-center rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-paper transition hover:bg-accent">Go home</a>
        <a href="#/tools" className="inline-flex min-h-[44px] items-center rounded-full border border-ink/10 bg-white px-5 py-2.5 text-sm font-semibold shadow-card transition hover:border-accent hover:text-accent">Browse tools</a>
      </div>
    </PageShell>
  );
}

interface Result {
  filename?: string;
  size?: number;
  download_url?: string;
  meta?: Record<string, unknown>;
  [k: string]: unknown;
}

function ToolPage({ tool }: { tool: Tool }) {
  const [files, setFiles] = useState<File[]>([]);
  const [second, setSecond] = useState<File | null>(null);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries((tool.fields || []).map((f) => [f.name, f.default || ''])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [drag, setDrag] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const mergeCountedRef = useRef(false);
  const Icon = ICONS[tool.id] || FileText;

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    const incoming = Array.from(list);
    setFiles((prev) => {
      const next = tool.multiple ? [...prev, ...incoming] : incoming.slice(0, 1);
      return tool.maxFiles ? next.slice(0, tool.maxFiles) : next;
    });
    setResult(null); setError(''); mergeCountedRef.current = false;
  };

  const process = async () => {
    setError(''); setResult(null); mergeCountedRef.current = false;
    if (files.length < (tool.minFiles || 1)) {
      setError(`Please add at least ${tool.minFiles || 1} file${(tool.minFiles || 1) > 1 ? 's' : ''}.`);
      return;
    }
    if (tool.secondFile && !second) { setError(`Please add the ${tool.secondFile.label}.`); return; }
    const form = new FormData();
    // appended in the exact order arranged in the drag-to-reorder cards
    if (tool.multiple) files.forEach((f) => form.append('files', f));
    else form.append('file', files[0]);
    if (tool.secondFile && second) form.append(tool.secondFile.name, second);
    Object.entries(values).forEach(([k, v]) => { if (v !== '') form.append(k, v); });
    setBusy(true);
    try {
      const res = await fetch(tool.endpoint, { method: 'POST', body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `Processing failed (${res.status}).`);
      setResult(data);
      // Gamification: merges/tools earn streak + coins (server-stored
      // when signed in; labelled guest fallback on this device).
      try {
        const token = localStorage.getItem('wersely-social-token');
        if (token) {
          void fetch('/api/social/game/activity', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json',
              Authorization: `Bearer ${token}` },
            body: JSON.stringify({
              kind: tool.id === 'merge' ? 'merge' : 'tool',
              tz_offset_minutes: -new Date().getTimezoneOffset(),
              local_hour: new Date().getHours(),
            }),
          }).then(() => window.dispatchEvent(
            new CustomEvent('wersely-game'))).catch(() => {});
        } else {
          const key = 'wersely-guest-game';
          const g = { coins: 0, streak: 0, lastDay: '', lastSpin: '',
            merges: 0, ...JSON.parse(localStorage.getItem(key) || '{}') };
          const today = new Date().toDateString();
          if (g.lastDay !== today) {
            const yesterday = new Date(Date.now() - 86400000).toDateString();
            g.streak = g.lastDay === yesterday ? g.streak + 1 : 1;
            g.lastDay = today;
          }
          g.coins += tool.id === 'merge' ? 10 : 5;
          if (tool.id === 'merge') g.merges += 1;
          localStorage.setItem(key, JSON.stringify(g));
          window.dispatchEvent(new CustomEvent('wersely-game'));
        }
      } catch { /* gamification is optional */ }
      celebrateTool(tool.name); // every tool + tool_complete event
      try {
        const recent = JSON.parse(localStorage.getItem('wersely-recent') || '[]');
        localStorage.setItem('wersely-recent', JSON.stringify([{ tool: tool.id, at: new Date().toISOString() }, ...recent].slice(0, 10)));
      } catch { /* local history is optional */ }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const reorderable = ['merge', 'jpg-to-pdf', 'png-to-pdf'].includes(tool.id);
  const meta = (result?.meta || {}) as Record<string, number | string>;
  const isCompress = tool.id === 'compress' && meta.original_size !== undefined;

  return (
    <main className="page-in mx-auto max-w-3xl px-4 py-6 sm:px-5 sm:py-8">
      <Breadcrumbs trail={[['Home', '#/'], ['Tools', '#/tools'], [tool.category, '#/tools'], [tool.name]]} />
      <div className="mt-5 flex items-start gap-4">
        <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-accent text-white shadow-lift">
          <Icon className="h-7 w-7" />
        </span>
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-ink/40">{tool.category}</p>
          <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight">{tool.name}</h1>
          <p className="mt-2 text-ink/60">{tool.blurb}</p>
        </div>
      </div>
      {tool.note && (
        <p className="mt-5 rounded-2xl border border-gold/30 bg-gold/10 px-4 py-3 text-sm text-ink/70">{tool.note}</p>
      )}

      {/* Step 1: upload */}
      <div
        role="button" tabIndex={0} aria-label="Upload files"
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => e.key === 'Enter' && inputRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); addFiles(e.dataTransfer.files); }}
        className={`mt-8 cursor-pointer rounded-3xl border-2 border-dashed bg-white px-5 py-7 text-center transition ${drag ? 'border-accent bg-accent-soft/60' : 'border-ink/15 hover:border-accent/50'}`}
      >
        <UploadCloud className="mx-auto h-9 w-9 text-accent" />
        <p className="mt-3 font-semibold">Drop {tool.multiple ? 'files' : 'a file'} here, or click to browse</p>
        <p className="mt-1 text-sm text-ink/50">Processed privately and deleted after download.</p>
        <input ref={inputRef} type="file" accept={tool.accept} multiple={tool.multiple} className="hidden"
          onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
      </div>

      {files.length > 0 && reorderable && (
        <FileOrder
          files={files}
          kind={tool.id === 'merge' ? 'pdf' : 'image'}
          onChange={(next) => { setFiles(next); setResult(null); }}
          onAddMore={() => inputRef.current?.click()}
        />
      )}

      {files.length > 0 && !reorderable && (
        <ul className="mt-4 space-y-2">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="flex items-center gap-3 rounded-2xl border border-ink/5 bg-white px-4 py-3 shadow-card">
              <FileText className="h-5 w-5 shrink-0 text-accent" />
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{f.name}</span>
              <span className="text-xs text-ink/45">{fmtSize(f.size)}</span>
              {tool.multiple && files.length > 1 && (
                <>
                  <button aria-label="Move up" className="grid min-h-[44px] min-w-[44px] place-items-center text-ink/40 hover:text-ink disabled:opacity-30" onClick={() => setFiles((p) => { const n = [...p]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; return n; })} disabled={i === 0}>↑</button>
                  <button aria-label="Move down" className="grid min-h-[44px] min-w-[44px] place-items-center text-ink/40 hover:text-ink disabled:opacity-30" onClick={() => setFiles((p) => { const n = [...p]; [n[i + 1], n[i]] = [n[i], n[i + 1]]; return n; })} disabled={i === files.length - 1}>↓</button>
                </>
              )}
              <button aria-label={`Remove ${f.name}`} className="grid min-h-[44px] min-w-[44px] place-items-center text-ink/40 hover:text-red-600"
                onClick={() => setFiles((p) => p.filter((_, j) => j !== i))}>
                <X className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {tool.secondFile && (
        <label className="mt-5 block rounded-2xl border border-ink/5 bg-white p-4 shadow-card">
          <span className="text-sm font-semibold">{tool.secondFile.label}</span>
          <input type="file" accept={tool.secondFile.accept} className="mt-2 block w-full text-sm"
            onChange={(e) => setSecond(e.target.files?.[0] || null)} />
        </label>
      )}

      {/* Step 2: options */}
      {tool.fields && tool.fields.length > 0 && (
        <div className="mt-4 grid gap-3 rounded-2xl border border-ink/5 bg-white p-4 shadow-card sm:grid-cols-2">
          {tool.fields.map((f) => (
            <label key={f.name} className="block">
              <span className="text-sm font-semibold">{f.label}</span>
              {f.type === 'select' ? (
                <select value={values[f.name]} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
                  className="mt-1.5 w-full rounded-xl border border-ink/10 px-3 py-2.5 text-sm outline-none focus:border-accent">
                  {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              ) : (
                <input
                  type={f.type} value={values[f.name]} placeholder={f.placeholder}
                  step={f.type === 'number' ? 'any' : undefined}
                  onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
                  className={`mt-1.5 rounded-xl border border-ink/10 px-3 py-2.5 text-sm outline-none focus:border-accent ${f.type === 'color' ? 'h-11 w-20 p-1' : 'w-full'}`}
                />
              )}
              {f.help && <span className="mt-1 block text-xs text-ink/45">{f.help}</span>}
            </label>
          ))}
        </div>
      )}

      {error && <p role="alert" className="mt-5 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{error}</p>}

      <button onClick={process} disabled={busy}
        className="mt-7 flex w-full items-center justify-center gap-2 rounded-xl bg-ink py-3.5 font-semibold text-paper shadow-card transition hover:bg-accent active:scale-[0.99] disabled:opacity-60">
        {busy ? <><Loader2 className="h-5 w-5 animate-spin" /> Processing…</> : <>{tool.name} <ArrowRight className="h-5 w-5" /></>}
      </button>

      {result && (
        <section className="mt-5 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4">
          <p className="flex items-center gap-2 font-semibold text-emerald-800">
            <span className="grid h-6 w-6 place-items-center rounded-full bg-emerald-600 text-white"><Check className="h-3.5 w-3.5" /></span>
            Done — your file is ready.
          </p>
          {isCompress && (
            <div className="mt-4 grid grid-cols-3 gap-3 text-center">
              <div className="rounded-2xl bg-white p-3"><p className="text-xs text-ink/45">Original</p><p className="font-semibold">{fmtSize(Number(meta.original_size))}</p></div>
              <div className="rounded-2xl bg-white p-3"><p className="text-xs text-ink/45">Compressed</p><p className="font-semibold">{fmtSize(Number(meta.compressed_size))}</p></div>
              <div className="rounded-2xl bg-white p-3"><p className="text-xs text-ink/45">Saved</p><p className="font-semibold text-emerald-700">{meta.saved_percent !== undefined ? `${meta.saved_percent}%` : '—'}</p></div>
            </div>
          )}
          {result.download_url ? (
            <>
              <p className="mt-3 text-sm text-ink/60">{result.filename} · {fmtSize(result.size)}</p>
              <a href={result.download_url}
                onClick={() => {
                  if (tool.id === 'merge' && !mergeCountedRef.current) {
                    mergeCountedRef.current = true;
                    recordMerge();
                  }
                }}
                className="mt-4 inline-flex items-center gap-2 rounded-full bg-emerald-700 px-6 py-3 font-semibold text-white transition hover:bg-emerald-800">
                <Download className="h-5 w-5" /> Download
              </a>
              <p className="mt-3 text-xs text-ink/45">One-time link — it expires within minutes and the file is deleted after download.</p>
            </>
          ) : (
            <pre className="mt-4 max-h-96 overflow-auto rounded-2xl bg-white p-4 text-xs leading-relaxed text-ink/75">
              {JSON.stringify(result, null, 2)}
            </pre>
          )}
          {Object.keys(meta).length > 0 && !isCompress && (
            <p className="mt-3 text-xs text-ink/50">{Object.entries(meta).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${String(v)}`).join(' · ')}</p>
          )}
        </section>
      )}

      <section className="mt-8">
        <h2 className="font-display text-2xl font-semibold tracking-tight">More in {tool.category}</h2>
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          {TOOLS.filter((t) => t.category === tool.category && t.id !== tool.id).slice(0, 4).map((t) => <ToolCard key={t.id} tool={t} />)}
        </div>
      </section>
      <SquareStack className="hidden" />
      <FileArchive className="hidden" />
    </main>
  );
}

function AnalyticsConsentBanner() {
  const [cfg, setCfg] = useState<PublicConfig | null>(null);
  const [choice, setChoice] = useState(() => analyticsConsent());
  useEffect(() => { fetchPublicConfig().then(setCfg).catch(() => {}); }, []);
  // No banner (and no tracking) until the owner configures GA4/Ads IDs.
  if (!trackingConfigured(cfg) || choice !== null) return null;
  const decide = (granted: boolean) => {
    setAnalyticsConsent(granted);
    setChoice(granted ? 'granted' : 'denied');
  };
  return (
    <div role="dialog" aria-label="Analytics consent"
      className="fixed bottom-4 left-1/2 z-[90] w-[min(94vw,520px)] -translate-x-1/2 rounded-3xl border border-ink/10 bg-white p-5 shadow-lift">
      <p className="text-sm font-semibold">🍪 Analytics &amp; ads cookies</p>
      <p className="mt-1 text-xs leading-relaxed text-ink/60">
        With your permission, Wersely uses Google Analytics / Google Ads
        measurement to understand which PDF tools people complete. Your
        documents are never tracked or shared. Decline and everything
        still works exactly the same.
      </p>
      <div className="mt-3 flex gap-2">
        <button type="button" onClick={() => decide(true)}
          className="min-h-[44px] flex-1 rounded-full bg-ink py-2.5 text-sm font-semibold text-paper transition hover:bg-accent active:scale-95">
          Accept
        </button>
        <button type="button" onClick={() => decide(false)}
          className="min-h-[44px] flex-1 rounded-full border border-ink/15 bg-white py-2.5 text-sm font-semibold transition hover:border-ink/40 active:scale-95">
          Decline
        </button>
      </div>
    </div>
  );
}

export default function App() {
  const route = useHashRoute();
  const profile = useProfile();
  const [hasSocial, setHasSocial] = useState(
    () => Boolean(localStorage.getItem('wersely-social-token')));
  useEffect(() => {
    const check = () => setHasSocial(
      Boolean(localStorage.getItem('wersely-social-token')));
    const id = window.setInterval(check, 2000);
    window.addEventListener('storage', check);
    return () => { window.clearInterval(id); window.removeEventListener('storage', check); };
  }, []);
  useEffect(() => {
    document.documentElement.dataset.vibe = profile.vibe;
  }, [profile.vibe]);
  useEffect(() => { initAnalytics(); }, []);
  const tool = route.page === 'tool' ? toolById(route.id) : undefined;
  return (
    <div className="relative flex min-h-screen min-h-[100dvh] flex-col">
      <SiteBackground />
      <a href="#/" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus({ preventScroll: true }); document.getElementById('main')?.scrollIntoView(); }} className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-paper">
        Skip to content
      </a>
      <div className="relative z-10 flex flex-1 flex-col">
        <Nav route={route} />
        <div className="flex-1 outline-none" id="main" tabIndex={-1}>
          {route.page === 'home' && <Home />}
          {route.page === 'tools' && <ToolsPage />}
          {route.page === 'tool' && (tool
            ? <ToolPage key={tool.id} tool={tool} />
            : <NotFoundPage />)}
          {route.page === 'friends' && (
            <Suspense fallback={<main className="mx-auto max-w-3xl px-5 py-20 text-center text-ink/55">Loading Friends…</main>}>
              <SocialPage />
            </Suspense>
          )}
          {route.page === 'characters' && <CharactersPage />}
          {route.page === 'pricing' && <PricingPage />}
          {route.page === 'about' && <AboutPage />}
          {route.page === 'coming-soon' && <ComingSoonPage />}
          {(route.page === 'terms' || route.page === 'privacy' || route.page === 'rules') && (
            <LegalPage kind={route.page} />
          )}
          {route.page === 'not-found' && <NotFoundPage />}
        </div>
        <Footer />
      </div>
      <BackgroundStudio />
      <AnalyticsConsentBanner />
      <CelebrationOverlay />
      {hasSocial && (
        <Suspense fallback={null}>
          <SocialAlerts />
        </Suspense>
      )}
    </div>
  );
}
