// Wersely festival engine, 2026–2036.
//
// Fixed-date and computed festivals (Thanksgiving, Labor Day, Easter…)
// are exact. Lunar-calendar festivals (Diwali, Holi, Eid, Lunar New Year…)
// use published expected dates and are labelled approximate in the UI —
// moon sighting can shift them by a day or two.
//
// Region is auto-detected from the browser timezone/locale (no location
// permission, nothing leaves the device) and can be overridden manually.

export type Region =
  | 'India' | 'United States' | 'United Kingdom' | 'UAE' | 'Canada'
  | 'Australia' | 'Europe' | 'Asia' | 'Africa' | 'Latin America' | 'Global';

export const REGIONS: { id: Region; label: string; flag: string }[] = [
  { id: 'India', label: 'India', flag: '🇮🇳' },
  { id: 'United States', label: 'United States', flag: '🇺🇸' },
  { id: 'United Kingdom', label: 'United Kingdom', flag: '🇬🇧' },
  { id: 'UAE', label: 'UAE', flag: '🇦🇪' },
  { id: 'Canada', label: 'Canada', flag: '🇨🇦' },
  { id: 'Australia', label: 'Australia', flag: '🇦🇺' },
  { id: 'Europe', label: 'Europe', flag: '🇪🇺' },
  { id: 'Asia', label: 'Asia', flag: '🌏' },
  { id: 'Africa', label: 'Africa', flag: '🌍' },
  { id: 'Latin America', label: 'Latin America', flag: '🌎' },
  { id: 'Global', label: 'Global', flag: '🌐' },
];

export function regionFlag(region: string): string {
  return REGIONS.find((r) => r.id === region)?.flag || '🌐';
}

export function detectRegion(): Region {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const locale = (navigator.language || '').toLowerCase();
    if (tz === 'Asia/Kolkata' || tz === 'Asia/Calcutta' || locale.endsWith('-in')) return 'India';
    if (tz === 'Asia/Dubai' || locale.endsWith('-ae')) return 'UAE';
    if (tz === 'Europe/London' || locale.endsWith('-gb')) return 'United Kingdom';
    if (tz.startsWith('Australia/') || locale.endsWith('-au')) return 'Australia';
    if (/^America\/(Toronto|Vancouver|Montreal|Winnipeg|Edmonton|Halifax|St_Johns)/.test(tz)
      || locale.endsWith('-ca')) return 'Canada';
    if (/^America\/(Mexico|Sao_Paulo|Argentina|Bogota|Lima|Santiago|Caracas|La_Paz|Asuncion|Montevideo|Guayaquil|Havana|Panama|Costa_Rica|Guatemala|El_Salvador|Managua|Tegucigalpa|Santo_Domingo|Puerto_Rico)/.test(tz)
      || /^(es|pt)-/.test(locale)) return 'Latin America';
    if (tz.startsWith('America/') || locale.endsWith('-us')) return 'United States';
    if (tz.startsWith('Europe/')) return 'Europe';
    if (tz.startsWith('Africa/')) return 'Africa';
    if (tz.startsWith('Asia/') || tz.startsWith('Pacific/')) return 'Asia';
  } catch { /* fall through */ }
  return 'Global';
}

export interface Festival {
  name: string;
  emoji: string;
  date: Date;
  regions: Region[]; // empty = celebrated everywhere
  approximate?: boolean;
  greeting: string; // short, one line, {name} placeholder
}

const ALL: Region[] = [];
const IN: Region[] = ['India'];
const US: Region[] = ['United States'];
const UK: Region[] = ['United Kingdom'];

function d(year: number, month1: number, day: number): Date {
  return new Date(year, month1 - 1, day);
}

/** nth weekday of a month: weekday 0=Sunday … 6=Saturday, n starting at 1. */
export function nthWeekday(year: number, month1: number, weekday: number, n: number): Date {
  const first = d(year, month1, 1);
  const offset = (weekday - first.getDay() + 7) % 7;
  return d(year, month1, 1 + offset + (n - 1) * 7);
}

export function thanksgiving(year: number): Date {
  return nthWeekday(year, 11, 4, 4); // 4th Thursday of November
}
export function dayAfterThanksgiving(year: number): Date {
  const t = thanksgiving(year);
  return d(year, 11, t.getDate() + 1);
}
export function usLaborDay(year: number): Date {
  return nthWeekday(year, 9, 1, 1); // 1st Monday of September
}

/** Western Easter Sunday via the Anonymous Gregorian computus. */
export function easter(year: number): Date {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const dd = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - dd - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return d(year, month, day);
}

// Expected lunar-calendar dates 2026–2036 (approximate, ±1–2 days).
// [month, day] per year.
const LUNAR: Record<string, { name: string; emoji: string; regions: Region[];
  greeting: string; dates: Record<number, [number, number]> }> = {
  diwali: {
    name: 'Diwali', emoji: '🪔', regions: ['India', 'Asia', 'Global'],
    greeting: 'Happy Diwali, {name}! 🪔',
    dates: { 2026: [11, 8], 2027: [10, 28], 2028: [10, 17], 2029: [11, 5],
      2030: [10, 26], 2031: [10, 15], 2032: [11, 2], 2033: [10, 22],
      2034: [10, 11], 2035: [10, 30], 2036: [10, 18] },
  },
  holi: {
    name: 'Holi', emoji: '🎨', regions: IN,
    greeting: 'Happy Holi, {name}! 🎨',
    dates: { 2026: [3, 4], 2027: [3, 22], 2028: [3, 11], 2029: [3, 1],
      2030: [3, 20], 2031: [3, 9], 2032: [2, 27], 2033: [3, 17],
      2034: [3, 6], 2035: [3, 25], 2036: [3, 13] },
  },
  eidFitr: {
    name: 'Eid al-Fitr', emoji: '🌙', regions: ['India', 'UAE', 'Asia', 'Africa', 'Global'],
    greeting: 'Eid Mubarak, {name}! 🌙',
    dates: { 2026: [3, 20], 2027: [3, 10], 2028: [2, 28], 2029: [2, 15],
      2030: [2, 5], 2031: [1, 26], 2032: [1, 15], 2033: [1, 3],
      2034: [12, 13], 2035: [12, 3], 2036: [11, 21] },
  },
  eidAdha: {
    name: 'Eid al-Adha', emoji: '🕌', regions: ['India', 'UAE', 'Asia', 'Africa', 'Global'],
    greeting: 'Eid Mubarak, {name}! 🕌',
    dates: { 2026: [5, 27], 2027: [5, 17], 2028: [5, 5], 2029: [4, 24],
      2030: [4, 14], 2031: [4, 3], 2032: [3, 23], 2033: [3, 13],
      2034: [3, 2], 2035: [2, 20], 2036: [2, 9] },
  },
  rakshaBandhan: {
    name: 'Raksha Bandhan', emoji: '🧵', regions: IN,
    greeting: 'Happy Raksha Bandhan, {name}! 🧵',
    dates: { 2026: [8, 28], 2027: [8, 17], 2028: [8, 5], 2029: [8, 24],
      2030: [8, 13], 2031: [8, 2], 2032: [8, 21], 2033: [8, 10],
      2034: [7, 30], 2035: [8, 18], 2036: [8, 7] },
  },
  janmashtami: {
    name: 'Janmashtami', emoji: '🦚', regions: IN,
    greeting: 'Happy Janmashtami, {name}! 🦚',
    dates: { 2026: [9, 4], 2027: [8, 25], 2028: [8, 13], 2029: [9, 1],
      2030: [8, 21], 2031: [8, 10], 2032: [8, 29], 2033: [8, 18],
      2034: [8, 7], 2035: [8, 26], 2036: [8, 14] },
  },
  ganeshChaturthi: {
    name: 'Ganesh Chaturthi', emoji: '🐘', regions: IN,
    greeting: 'Happy Ganesh Chaturthi, {name}! 🐘',
    dates: { 2026: [9, 14], 2027: [9, 4], 2028: [8, 23], 2029: [9, 11],
      2030: [9, 1], 2031: [8, 21], 2032: [9, 8], 2033: [8, 29],
      2034: [8, 18], 2035: [9, 6], 2036: [8, 26] },
  },
  navratri: {
    name: 'Navratri begins', emoji: '🪔', regions: IN,
    greeting: 'Happy Navratri, {name}! 🪔',
    dates: { 2026: [10, 11], 2027: [9, 30], 2028: [9, 19], 2029: [10, 8],
      2030: [9, 28], 2031: [9, 17], 2032: [10, 5], 2033: [9, 25],
      2034: [9, 14], 2035: [10, 3], 2036: [9, 22] },
  },
  lunarNewYear: {
    name: 'Lunar New Year', emoji: '🧧', regions: ['Asia', 'Global'],
    greeting: 'Happy Lunar New Year, {name}! 🧧',
    dates: { 2026: [2, 17], 2027: [2, 6], 2028: [1, 26], 2029: [2, 13],
      2030: [2, 3], 2031: [1, 23], 2032: [2, 11], 2033: [1, 31],
      2034: [2, 19], 2035: [2, 8], 2036: [1, 28] },
  },
};

export function festivalsForYear(year: number): Festival[] {
  const list: Festival[] = [];
  const add = (name: string, emoji: string, date: Date, regions: Region[],
    greeting: string, approximate = false) =>
    list.push({ name, emoji, date, regions, greeting, approximate });

  // Everywhere
  add('New Year', '🎉', d(year, 1, 1), ALL, 'Happy New Year, {name}! 🎉');
  add("Valentine's Day", '💌', d(year, 2, 14), ALL, 'Happy Valentine’s Day, {name}! 💌');
  add("International Women's Day", '🌸', d(year, 3, 8), ALL, 'Happy Women’s Day, {name}! 🌸');
  add('Earth Day', '🌍', d(year, 4, 22), ALL, 'Happy Earth Day, {name}! 🌍');
  add("Mother's Day", '💐', nthWeekday(year, 5, 0, 2),
    ['United States', 'India', 'Canada', 'Australia', 'Europe', 'Global'],
    'Happy Mother’s Day, {name}! 💐');
  add("Father's Day", '👔', nthWeekday(year, 6, 0, 3),
    ['United States', 'India', 'Canada', 'United Kingdom', 'Global'],
    'Happy Father’s Day, {name}! 👔');
  add('Halloween', '🎃', d(year, 10, 31), ['United States', 'Canada', 'United Kingdom', 'Europe', 'Global'],
    'Happy Halloween, {name}! 🎃');
  add('Christmas', '🎄', d(year, 12, 25), ALL, 'Merry Christmas, {name}! 🎄');
  add("New Year's Eve", '🥂', d(year, 12, 31), ALL, 'Happy New Year’s Eve, {name}! 🥂');

  const e = easter(year);
  add('Good Friday', '🕊️', d(year, e.getMonth() + 1, e.getDate() - 2),
    ['United States', 'United Kingdom', 'Europe', 'Canada', 'Australia', 'India', 'Global'],
    'Wishing you a peaceful Good Friday, {name} 🕊️');
  add('Easter', '🐣', e,
    ['United States', 'United Kingdom', 'Europe', 'Canada', 'Australia', 'Global'],
    'Happy Easter, {name}! 🐣');

  // India
  add('Republic Day', '🇮🇳', d(year, 1, 26), IN, 'Happy Republic Day, {name}! 🇮🇳');
  add('Labour Day', '🛠️', d(year, 5, 1),
    ['India', 'Europe', 'Asia', 'Africa', 'Latin America', 'Global'],
    'Happy Labour Day, {name}! 🛠️');
  add('Independence Day', '🇮🇳', d(year, 8, 15), IN, 'Happy Independence Day, {name}! 🇮🇳');
  add('Gandhi Jayanti', '🕊️', d(year, 10, 2), IN, 'Happy Gandhi Jayanti, {name}! 🕊️');

  // United States
  add('Independence Day', '🎆', d(year, 7, 4), US, 'Happy 4th of July, {name}! 🎆');
  add('Labor Day', '🛠️', usLaborDay(year), US, 'Happy Labor Day, {name}! 🛠️');
  add('Thanksgiving', '🦃', thanksgiving(year), ['United States', 'Global'],
    'Happy Thanksgiving, {name}! 🦃');
  add('Day after Thanksgiving', '🛍️', dayAfterThanksgiving(year), US,
    'Happy day after Thanksgiving, {name}! 🛍️');

  // Other regions
  add("St Patrick's Day", '☘️', d(year, 3, 17), [...UK, 'United States', 'Europe'],
    'Happy St Patrick’s Day, {name}! ☘️');
  add('Canada Day', '🍁', d(year, 7, 1), ['Canada'], 'Happy Canada Day, {name}! 🍁');
  add('Australia Day', '🦘', d(year, 1, 26), ['Australia'], 'Happy Australia Day, {name}! 🦘');
  add('Boxing Day', '🎁', d(year, 12, 26), [...UK, 'Canada', 'Australia'],
    'Happy Boxing Day, {name}! 🎁');
  add('UAE National Day', '🇦🇪', d(year, 12, 2), ['UAE'], 'Happy UAE National Day, {name}! 🇦🇪');

  // Lunar-calendar table (approximate)
  for (const fest of Object.values(LUNAR)) {
    const md = fest.dates[year];
    if (md) add(fest.name, fest.emoji, d(year, md[0], md[1]), fest.regions, fest.greeting, true);
  }
  // Dussehra ≈ Navratri start + 9 days
  const nav = LUNAR.navratri.dates[year];
  if (nav) {
    const start = d(year, nav[0], nav[1]);
    add('Dussehra', '🏹', new Date(start.getTime() + 9 * 86400000), IN,
      'Happy Dussehra, {name}! 🏹', true);
  }

  return list.sort((a, b) => a.date.getTime() - b.date.getTime());
}

function inRegion(fest: Festival, region: Region): boolean {
  return fest.regions.length === 0 || fest.regions.includes(region);
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear()
    && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** Today's festival for the region, if any. */
export function festivalToday(region: Region, today = new Date()): Festival | null {
  return festivalsForYear(today.getFullYear())
    .find((f) => inRegion(f, region) && sameDay(f.date, today)) ?? null;
}

/** Next `count` festivals for the region (today excluded, rolls into next year). */
export function upcomingFestivals(region: Region, count = 3, today = new Date()): Festival[] {
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const pool = [
    ...festivalsForYear(today.getFullYear()),
    ...festivalsForYear(today.getFullYear() + 1),
  ];
  return pool
    .filter((f) => inRegion(f, region) && f.date.getTime() > start.getTime())
    .slice(0, count);
}

export function festivalGreeting(fest: Festival, username: string): string {
  return fest.greeting.replace('{name}', username || 'friend');
}

export function formatFestivalDate(fest: Festival): string {
  const label = fest.date.toLocaleDateString(undefined,
    { weekday: 'short', day: 'numeric', month: 'short' });
  return fest.approximate ? `${label} · approx.` : label;
}
