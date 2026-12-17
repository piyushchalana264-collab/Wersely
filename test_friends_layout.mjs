// Friends page organisation + incoming-call popup check.
// Final tabs: Chats (conversations+friends+requests+people/search
// +groups+teams),
// Groups, Play (streaks/coins/spin/puzzle/anonymous/confessions/
// compliments only), More.
// panels stay mounted, prominent incoming voice-call overlay any page.
// Run: node tests/test_friends_layout.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const social = readFileSync(join(root, 'frontend/src/Social.tsx'), 'utf8');
const app = readFileSync(join(root, 'frontend/src/App.tsx'), 'utf8');
const css = readFileSync(join(root, 'frontend/src/index.css'), 'utf8');
let pass = 0, fail = 0;
const check = (n, c) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}`); c ? pass++ : fail++; };

for (const [id, label] of [['chats', 'Chats'],
  ['play', 'Play'], ['more', 'More']]) {
  check(`tab ${label} present`, social.includes(`['${id}',`)
    && social.includes(`'${label}'`));
}
check('sticky scrollable tab bar, aria tabs',
  social.includes('role="tablist"') && social.includes('aria-selected={section === id}')
  && social.includes('sticky top-16'));
check('friend-request badge on Chats tab',
  social.includes('incoming.length > 0') && social.includes('friend requests'));
check('Play conditionally rendered, absent from Chats DOM (grid/hidden bug)',
  social.includes("{section === 'play' && (")
  && !social.includes("hidden={section !== 'play'}")
  && css.includes('[hidden] { display: none !important; }'));
check('other panels hidden, no stray tabs',
  !social.includes("section !== 'groups'")
  && !social.includes("section !== 'people'")
  && !social.includes("section !== 'friends'")
  && social.includes("hidden={section !== 'more'}"));
check('all features still present',
  ['<GroupsPanel', '<TeamsPanel', '<GamePanel', '<PuzzlePanel',
   '<ComplimentsPanel', '<QuestionsPanel', '<ConfessionsPanel',
   '<ListenPanel', 'EmojiPicker', 'ReactionBar', 'Exchange socials',
   'Voice call', 'Read / write a review']
    .every((x) => social.includes(x)));
check('chats tab = conversations + friends + requests + people/search',
  social.includes('aria-label="Your chats"')
  && social.includes('aria-label="Your friends"')
  && social.includes('aria-label="Incoming friend requests"')
  && social.includes('aria-label="Search people by username"')
  && social.includes('aria-label="People open to add friends"')
  && !social.includes("['friends',") && !social.includes("['people',")
  && !social.includes("['groups',")
  && social.includes('<GroupsPanel') && social.includes('<TeamsPanel'));
check('opening chat switches to Chats tab',
  (social.match(/setSection\('chats'\)/g) || []).length >= 2);
check('safety strip small, full wording on Rules page',
  social.includes('Safe by design — blocked before delivery')
  && social.includes('href="#/rules"') && !social.includes('RulesSection'));
check('search inside Chats tab',
  social.includes('Find by username'));

// Incoming voice call receiving popup
check('SocialAlerts mounted globally in App (any page)',
  app.includes('<SocialAlerts />'));
check('incoming poll every 2.5s while signed in',
  social.includes("'/api/social/calls/incoming'")
  && social.includes('window.setInterval(poll, 2500)'));
check('prominent centred overlay above everything',
  social.includes('fixed inset-0 z-[90]')
  && social.includes('role="alertdialog"'));
check('big animated DP + caller name + ringing label',
  social.includes('size="h-24 w-24 text-3xl"')
  && social.includes('Incoming voice call…')
  && social.includes('animate-ping'));
check('big Accept/Decline buttons',
  (social.match(/min-h-\[56px\]/g) || []).length >= 2
  && social.includes('> Decline') || social.includes('Decline\n'));
check('ringing loop: repeat vibrate + ringtone',
  social.includes('Ringing loop') && social.includes('navigator.vibrate?.([250, 120, 250])')
  && social.includes('window.setInterval(ring, 2600)'));
check('ring sound toggle in popup, persisted prefs',
  social.includes('Ring sound on') && social.includes('saveAlertPrefs(next)'));
check('browser notification when tab hidden',
  social.includes('Incoming voice call · ${incoming.from.username}'));
check('accept busy guard (poll does not tear down while answering)',
  social.includes('!callRef.current.busy'));

// Play features ONLY under Play tab
const playBlock = social.slice(
  social.indexOf("{section === 'play' && ("),
  social.indexOf("hidden={section !== 'more'}", social.indexOf("{section === 'play' && (")));
check('play tab holds game/puzzle/compliments/questions/confessions',
  ['<GamePanel me={me} />', '<PuzzlePanel />', '<ComplimentsPanel',
   '<QuestionsPanel', '<ConfessionsPanel']
    .every((x) => playBlock.includes(x)));
check('each play panel rendered exactly once (no leak copies)',
  ['<GamePanel', '<PuzzlePanel', '<ComplimentsPanel', '<QuestionsPanel',
   '<ConfessionsPanel']
    .every((x) => (social.match(new RegExp(x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length === 1));
check('no guest game panel on sign-in, ask-anonymously only in Play panel',
  !social.includes('<GamePanel me={null} />')
  && (social.match(/Ask anonymously/g) || []).length === 1
  && social.indexOf('Ask anonymously') < social.indexOf('function ConfessionsPanel'));
check('groups/teams inside Chats, profile/settings under More',
  !social.includes("['groups',") && !social.includes("section !== 'groups'")
  && social.indexOf('<GroupsPanel') > social.indexOf('aria-label="People open to add friends"')
  && social.indexOf('<TeamsPanel') > social.indexOf('<GroupsPanel')
  && social.includes('aria-label="Message alerts and voice calls"'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
