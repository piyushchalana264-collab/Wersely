"""Built-in Wersely GIF catalog — 100% original animated assets.

Chat attachments are not allowed on Wersely: no files, images, videos or
documents can be shared. The only visual messages are GIFs chosen from
this picker catalog. Every entry is an original Wersely creation rendered
on the fly as an animated SVG (emoji + motion + gradient) by
``render_gif_svg`` — no copyrighted GIFs, characters or artwork, and no
external GIF service is contacted. Users cannot supply GIF URLs: the
server only accepts catalog ids listed here.

Optional external providers (Tenor/GIPHY) are deliberately NOT enabled:
their catalogs contain third-party content whose licensing varies, which
conflicts with Wersely's original-content rule.
"""
from __future__ import annotations

import html

# id, title, category, keywords, emoji, gradient-from, gradient-to, motion
_CATALOG = [
    ("happy-wave", "Happy wave", "happy", "hello hi wave smile glad", "👋", "#F7C873", "#E87A5D", "wave"),
    ("happy-sun", "Sunny smile", "happy", "sun smile cheerful morning", "🌞", "#FDE68A", "#F59E0B", "bounce"),
    ("happy-dance", "Happy dance", "happy", "dance joy yay groove", "💃", "#F7B8CC", "#7C5CD6", "wiggle"),
    ("happy-cat", "Happy cat", "happy", "cat cute smile purr", "😺", "#FDE7EF", "#E98CAE", "bounce"),
    ("thanks-heart", "Thank you", "thanks", "thank thanks grateful heart", "🙏", "#F7C873", "#C15F3C", "pulse"),
    ("thanks-bouquet", "Flowers for you", "thanks", "thanks flowers bouquet kind", "💐", "#FDE7EF", "#2FA37C", "float"),
    ("thanks-bow", "Grateful bow", "thanks", "thanks bow respect grateful", "🙇", "#E9E2D4", "#8E4A7A", "bounce"),
    ("celebrate-confetti", "Confetti party", "celebrate", "party celebrate confetti yay win", "🎉", "#7C5CD6", "#C9A227", "burst"),
    ("celebrate-trophy", "You won", "celebrate", "win trophy champion success", "🏆", "#FDE68A", "#C9A227", "pulse"),
    ("celebrate-cake", "Celebration cake", "celebrate", "birthday cake party celebrate", "🎂", "#F7B8CC", "#E87A5D", "float"),
    ("celebrate-fireworks", "Fireworks", "celebrate", "fireworks festival celebrate night", "🎆", "#1D2B53", "#7C5CD6", "burst"),
    ("sorry-please", "Sorry", "sorry", "sorry apology please forgive", "🥺", "#BFE6EF", "#7C5CD6", "pulse"),
    ("sorry-flower", "Sorry flower", "sorry", "sorry flower apology peace", "🌷", "#FDE7EF", "#E98CAE", "float"),
    ("lol-laugh", "Laughing", "lol", "lol laugh funny haha", "😂", "#FDE68A", "#F59E0B", "wiggle"),
    ("lol-rofl", "Rolling laughing", "lol", "rofl lol funny laugh", "🤣", "#F7C873", "#E87A5D", "spin"),
    ("lol-clown", "Silly clown", "lol", "silly funny clown joke", "🤡", "#BFE6EF", "#E87A5D", "wiggle"),
    ("festival-diwali", "Diwali diya", "festival", "diwali deepavali lamp festival lights", "🪔", "#3B1D5E", "#C9A227", "pulse"),
    ("festival-christmas", "Merry Christmas", "festival", "christmas xmas tree santa holiday", "🎄", "#14532D", "#C15F3C", "float"),
    ("festival-newyear", "Happy New Year", "festival", "new year january celebrate fireworks", "🥳", "#1D2B53", "#C9A227", "burst"),
    ("festival-eid", "Eid Mubarak", "festival", "eid ramadan crescent moon festival", "🌙", "#0B2B33", "#2FA37C", "float"),
    ("festival-holi", "Happy Holi", "festival", "holi colours colors festival spring", "🎨", "#E98CAE", "#2FA37C", "burst"),
    ("festival-thanks", "Thanksgiving", "festival", "thanksgiving autumn grateful harvest", "🦃", "#92400E", "#C9A227", "bounce"),
    ("love-hearts", "Sending love", "love", "love heart care hugs", "❤️", "#F7B8CC", "#C15F3C", "pulse"),
    ("love-hug", "Warm hug", "love", "hug care comfort love", "🤗", "#FDE7EF", "#F7C873", "bounce"),
    ("wow-amazing", "Wow", "wow", "wow amazing surprised shock", "🤩", "#7C5CD6", "#F59E0B", "burst"),
    ("wow-mindblown", "Mind blown", "wow", "mind blown wow amazing", "🤯", "#E87A5D", "#7C5CD6", "wiggle"),
    ("bye-wave", "Goodbye", "bye", "bye goodbye see you later", "👋", "#BFE6EF", "#3E8FB0", "wave"),
    ("bye-moon", "Good night", "bye", "night sleep bye moon", "🌙", "#1D2B53", "#3E8FB0", "float"),
    ("luck-clover", "Good luck", "good luck", "luck clover fortune best", "🍀", "#BBF7D0", "#2FA37C", "pulse"),
    ("luck-star", "Lucky star", "good luck", "star luck wish shine", "⭐", "#1D2B53", "#C9A227", "spin"),
    ("ok-thumbs", "Thumbs up", "ok", "ok yes thumbs up done agree", "👍", "#BBF7D0", "#3E8FB0", "bounce"),
    ("ok-check", "Done", "ok", "done check complete finished", "✅", "#BBF7D0", "#14532D", "pulse"),
    ("think-idea", "Idea", "think", "idea think lightbulb smart", "💡", "#FDE68A", "#C15F3C", "pulse"),
    ("coffee-break", "Coffee break", "chill", "coffee break relax morning", "☕", "#E9E2D4", "#92400E", "float"),
    ("chill-music", "Chill music", "chill", "music chill relax song", "🎧", "#7C5CD6", "#0B2B33", "wiggle"),
    ("work-pdf", "PDF power", "work", "pdf work document merge done", "📄", "#FAF6EF", "#C15F3C", "bounce"),
]

GIF_CATALOG = [
    {"id": i, "title": t, "category": c, "keywords": k, "emoji": e,
     "from": a, "to": b, "motion": m,
     "url": f"/api/social/gifs/{i}.svg"}
    for (i, t, c, k, e, a, b, m) in _CATALOG
]
GIF_BY_ID = {g["id"]: g for g in GIF_CATALOG}
GIF_CATEGORIES = sorted({g["category"] for g in GIF_CATALOG})


def render_gif_svg(gif: dict) -> str:
    """Original animated SVG 'GIF': gradient stage, floating sparkles and a
    big animated emoji. Pure generated artwork — nothing copied."""
    title = html.escape(gif["title"])
    emoji = html.escape(gif["emoji"])
    motion = gif["motion"]
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240" role="img" aria-label="{title}">
<title>{title} — original Wersely GIF</title>
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="{gif['from']}"/><stop offset="1" stop-color="{gif['to']}"/>
</linearGradient>
</defs>
<style>
.stage{{fill:url(#bg)}}
.emoji{{font-size:104px;text-anchor:middle;transform-origin:160px 118px}}
.bounce{{animation:bounce 1.1s ease-in-out infinite}}
.wave{{animation:wave 1.2s ease-in-out infinite}}
.wiggle{{animation:wiggle .9s ease-in-out infinite}}
.pulse{{animation:pulse 1.3s ease-in-out infinite}}
.float{{animation:float 2.4s ease-in-out infinite}}
.spin{{animation:spin 2.2s ease-in-out infinite}}
.burst{{animation:burst 1.4s ease-in-out infinite}}
.spark{{fill:#fff;opacity:.85;animation:twinkle 1.6s ease-in-out infinite}}
.s2{{animation-delay:.4s}}.s3{{animation-delay:.8s}}.s4{{animation-delay:1.1s}}
.label{{font:600 19px system-ui,sans-serif;fill:#fff;text-anchor:middle;
paint-order:stroke;stroke:rgba(0,0,0,.28);stroke-width:4}}
@keyframes bounce{{0%,100%{{transform:translateY(0)}}50%{{transform:translateY(-20px)}}}}
@keyframes wave{{0%,100%{{transform:rotate(-9deg)}}50%{{transform:rotate(11deg)}}}}
@keyframes wiggle{{0%,100%{{transform:rotate(-6deg) scale(1)}}50%{{transform:rotate(6deg) scale(1.07)}}}}
@keyframes pulse{{0%,100%{{transform:scale(1)}}50%{{transform:scale(1.16)}}}}
@keyframes float{{0%,100%{{transform:translateY(4px)}}50%{{transform:translateY(-12px)}}}}
@keyframes spin{{0%{{transform:rotate(-12deg)}}50%{{transform:rotate(12deg) scale(1.08)}}100%{{transform:rotate(-12deg)}}}}
@keyframes burst{{0%,100%{{transform:scale(1)}}35%{{transform:scale(1.22) rotate(-4deg)}}65%{{transform:scale(1.1) rotate(4deg)}}}}
@keyframes twinkle{{0%,100%{{opacity:.25;transform:scale(.7)}}50%{{opacity:1;transform:scale(1.25)}}}}
@media (prefers-reduced-motion:reduce){{*{{animation:none!important}}}}
</style>
<rect class="stage" width="320" height="240" rx="24"/>
<circle class="spark" cx="46" cy="44" r="5"/><circle class="spark s2" cx="278" cy="38" r="4"/>
<circle class="spark s3" cx="292" cy="168" r="6"/><circle class="spark s4" cx="34" cy="182" r="4"/>
<circle class="spark s2" cx="160" cy="30" r="3"/>
<text class="emoji {motion}" x="160" y="150">{emoji}</text>
<text class="label" x="160" y="216">{title}</text>
</svg>"""
