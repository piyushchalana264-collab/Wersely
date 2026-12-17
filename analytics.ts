// Google Ads / GA4 preparation — env-configured, consent-first.
//
// No fake IDs: tracking loads ONLY when the owner sets GA4_ID and/or
// GOOGLE_ADS_ID on the server (exposed via GET /api/config/public)
// AND the visitor accepts the consent banner. Until then this module
// does nothing except capture first-touch UTM parameters locally.
// Events: tool_complete, merge, signup. See GOOGLE_ADS.md (repo root).

export interface PublicConfig {
  ga4_id: string;
  google_ads_id: string;
  site_url: string;
}

const CONSENT_KEY = 'wersely-analytics-consent'; // 'granted' | 'denied'
const FIRST_TOUCH_KEY = 'wersely-first-touch';

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

let config: PublicConfig | null = null;
let loaded = false;

/** Capture utm_* / gclid first-touch (never overwritten afterwards). */
export function captureFirstTouch(): Record<string, string> {
  try {
    const existing = localStorage.getItem(FIRST_TOUCH_KEY);
    if (existing) return JSON.parse(existing) as Record<string, string>;
    const params = new URLSearchParams(window.location.search);
    // Hash-routed links can carry UTMs after the hash too.
    const hashQuery = window.location.hash.split('?')[1];
    if (hashQuery) {
      new URLSearchParams(hashQuery).forEach((v, k) => {
        if (!params.has(k)) params.set(k, v);
      });
    }
    const touch: Record<string, string> = {};
    for (const key of ['utm_source', 'utm_medium', 'utm_campaign',
      'utm_term', 'utm_content', 'gclid']) {
      const value = params.get(key);
      if (value) touch[key] = value.slice(0, 200);
    }
    if (Object.keys(touch).length) {
      touch.landing_page = window.location.pathname + window.location.hash;
      touch.captured_at = new Date().toISOString();
      localStorage.setItem(FIRST_TOUCH_KEY, JSON.stringify(touch));
    }
    return touch;
  } catch {
    return {};
  }
}

export function analyticsConsent(): 'granted' | 'denied' | null {
  try {
    const v = localStorage.getItem(CONSENT_KEY);
    return v === 'granted' || v === 'denied' ? v : null;
  } catch {
    return null;
  }
}

export function setAnalyticsConsent(granted: boolean) {
  try {
    localStorage.setItem(CONSENT_KEY, granted ? 'granted' : 'denied');
  } catch { /* private mode */ }
  if (granted) void loadGtag();
}

export async function fetchPublicConfig(): Promise<PublicConfig> {
  if (config) return config;
  try {
    const res = await fetch('/api/config/public');
    const data = await res.json().catch(() => ({}));
    config = {
      ga4_id: typeof data.ga4_id === 'string' ? data.ga4_id : '',
      google_ads_id: typeof data.google_ads_id === 'string'
        ? data.google_ads_id : '',
      site_url: typeof data.site_url === 'string' ? data.site_url : '',
    };
  } catch {
    config = { ga4_id: '', google_ads_id: '', site_url: '' };
  }
  return config;
}

export function trackingConfigured(c: PublicConfig | null): boolean {
  return Boolean(c && (c.ga4_id || c.google_ads_id));
}

async function loadGtag() {
  if (loaded || analyticsConsent() !== 'granted') return;
  const cfg = await fetchPublicConfig();
  const primaryId = cfg.ga4_id || cfg.google_ads_id;
  if (!primaryId) return; // no owner-configured IDs: load nothing
  loaded = true;
  window.dataLayer = window.dataLayer || [];
  window.gtag = (...args: unknown[]) => {
    window.dataLayer?.push(args);
  };
  window.gtag('consent', 'default', {
    ad_storage: 'granted',
    analytics_storage: 'granted',
    ad_user_data: 'granted',
    ad_personalization: 'granted',
  });
  window.gtag('js', new Date());
  if (cfg.ga4_id) window.gtag('config', cfg.ga4_id);
  if (cfg.google_ads_id) window.gtag('config', cfg.google_ads_id);
  const script = document.createElement('script');
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(primaryId)}`;
  document.head.appendChild(script);
}

/** Send a conversion event (no-op until IDs + consent exist). */
export function trackEvent(name: 'tool_complete' | 'merge' | 'signup',
  params: Record<string, unknown> = {}) {
  if (!loaded || !window.gtag || analyticsConsent() !== 'granted') return;
  window.gtag('event', name, { ...captureFirstTouch(), ...params });
}

/** Wire Wersely's existing completion events to analytics once. */
export function initAnalytics() {
  captureFirstTouch();
  // /tools/<id> ad/SEO landing URLs open that tool in the hash SPA.
  const landing = window.location.pathname.match(/^\/tools\/([\w-]+)\/?$/);
  if (landing && !window.location.hash) {
    window.location.hash = `#/tool/${landing[1]}`;
  }
  void fetchPublicConfig().then(() => {
    if (analyticsConsent() === 'granted') void loadGtag();
  });
  window.addEventListener('wersely:tool-complete', (e) => {
    const detail = (e as CustomEvent<{ toolName?: string }>).detail;
    trackEvent('tool_complete', { tool_name: detail?.toolName || '' });
  });
  window.addEventListener('wersely:merge-complete', () => {
    trackEvent('merge', { tool_name: 'Merge PDF' });
  });
  window.addEventListener('wersely:signup', () => {
    trackEvent('signup', { method: 'wersely_social' });
  });
}
