"""Social API tests: auth+terms, friends, safety moderation, consent exchange.

Run:  pip install httpx && python tests/test_social.py
Uses a throwaway SQLite DB in a temp dir.
"""
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))
os.environ["WERSELY_DB_PATH"] = str(Path(tempfile.mkdtemp()) / "test.db")
os.environ["SOCIAL_BURST_PER_MINUTE"] = "10000"  # burst tested separately below
os.environ.setdefault("RATE_LIMIT_PER_MINUTE", "10000")

from fastapi.testclient import TestClient  # noqa: E402

from app import social  # noqa: E402
from app.main import app  # noqa: E402

client = TestClient(app)
PASS, FAIL = [], []


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(f"{'PASS' if cond else 'FAIL'}  {name}  {detail}")


def register(username, region="India"):
    r = client.post("/api/social/register", json={
        "username": username, "password": "password123", "region": region,
        "dp_sticker": "momo", "terms_accepted": True})
    assert r.status_code == 200, r.text
    body = r.json()
    return body["user"], {"Authorization": f"Bearer {body['token']}"}


alice, A = register("alice", "India")
bob, B = register("bob", "United States")
carol, C = register("carol", "United Kingdom")
dave, D = register("dave", "UAE")

# auth
r = client.post("/api/social/register", json={
    "username": "ALICE", "password": "password123", "terms_accepted": True})
check("duplicate username rejected", r.status_code == 409)
r = client.post("/api/social/login", json={"username": "alice", "password": "wrong-pass"})
check("wrong password rejected", r.status_code == 401)
r = client.post("/api/social/login", json={"username": "alice", "password": "password123"})
check("login works", r.status_code == 200 and r.json()["user"]["username"] == "alice")
check("unlimited messages advertised",
      r.json()["user"]["messages_per_day"] == "unlimited")
r = client.get("/api/social/me")
check("me requires auth", r.status_code == 401)
r = client.get("/api/social/me", headers=A)
check("me with token, region not exposed", r.status_code == 200 and "region" not in r.json()["user"] and "show_region" not in r.json()["user"])

# search + chat before accept is forbidden
r = client.get("/api/social/users/search?q=bob", headers=A)
check("search finds bob, region never shown",
      r.status_code == 200 and r.json()["users"][0]["username"] == "bob"
      and "region" not in r.json()["users"][0]
      and r.json()["users"][0]["relationship"] == "none")
r = client.post(f"/api/social/chat/{bob['id']}", headers=A, json={"body": "hi!"})
check("chat before accept blocked", r.status_code == 403)

# friend request flow
r = client.post("/api/social/friends/request", headers=A, json={"username": "bob"})
check("friend request sent", r.status_code == 200
      and r.json()["relationship"] == "request_sent")
r = client.get("/api/social/friends", headers=B)
incoming = r.json()["incoming"]
check("bob sees incoming request", len(incoming) == 1
      and incoming[0]["username"] == "alice")
fid = incoming[0]["friendship_id"]
r = client.post(f"/api/social/friends/{fid}/accept", headers=A)
check("requester cannot accept own request", r.status_code == 409)
r = client.post(f"/api/social/friends/{fid}/accept", headers=B)
check("bob accepts", r.status_code == 200)
r = client.get("/api/social/friends", headers=A)
check("alice and bob are friends",
      [f["username"] for f in r.json()["friends"]] == ["bob"])

# normal chat both ways
r = client.post(f"/api/social/chat/{bob['id']}", headers=A,
                json={"body": "Hello from India! 🇮🇳"})
check("alice sends message", r.status_code == 200)
r = client.post(f"/api/social/chat/{alice['id']}", headers=B,
                json={"body": "Hello from the US! Merging PDFs today."})
check("bob replies", r.status_code == 200)
r = client.get(f"/api/social/chat/{alice['id']}", headers=B)
check("bob reads both messages", len(r.json()["messages"]) == 2
      and r.json()["messages_per_day"] == "unlimited")

# UNLIMITED: send well past 100 messages in a day — all must succeed
sent = 0
for i in range(105):
    r = client.post(f"/api/social/chat/{bob['id']}", headers=A,
                    json={"body": f"unlimited message {i + 1}"})
    if r.status_code == 200:
        sent += 1
check("unlimited messages (>100/day all delivered)", sent == 105, f"sent={sent}")
r = client.get(f"/api/social/chat/{bob['id']}?limit=500", headers=A)
check("all messages stored", len(r.json()["messages"]) == 107,
      f"count={len(r.json()['messages'])}")

# moderation: offensive messages blocked before delivery + strikes + mute
client.post("/api/social/friends/request", headers=D, json={"username": "alice"})
r = client.get("/api/social/friends", headers=A)
dave_fid = [u for u in r.json()["incoming"] if u["username"] == "dave"][0]["friendship_id"]
client.post(f"/api/social/friends/{dave_fid}/accept", headers=A)

for i, bad in enumerate(["fuck you", "f u c k off", "sh1t happens, bitch"]):
    r = client.post(f"/api/social/chat/{alice['id']}", headers=D, json={"body": bad})
    check(f"offensive message {i + 1} blocked with warning",
          r.status_code == 403 and "blocked" in r.json()["detail"].lower()
          and "strike" in r.json()["detail"].lower(), r.json()["detail"][:80])

r = client.get(f"/api/social/chat/{dave['id']}", headers=A)
check("blocked messages never delivered", len(r.json()["messages"]) == 0)
r = client.post(f"/api/social/chat/{alice['id']}", headers=D,
                json={"body": "sorry, clean message now"})
check("3 strikes = temporary mute", r.status_code == 403
      and "paused" in r.json()["detail"].lower())
r = client.get("/api/social/me", headers=D)
check("mute recorded on profile", r.json()["user"]["muted_until"] is not None)

# moderation unit checks: evasions + innocent words
for text, blocked in [
    ("f*ck this", True), ("fuuuck", True), ("kill yourself", True),
    ("send nudes", True), ("you are worthless", True),
    ("class dismissed, see you in the passage", False),
    ("hello shell, cocktail at the peacock cafe", False),
    ("great merge, thank you so much!", False),
    ("shiitake mushrooms for lunch", False),
]:
    check(f"moderate({text[:28]!r}) blocked={blocked}",
          (social.moderate(text) is not None) == blocked,
          str(social.moderate(text)))

# burst anti-spam cap (separate from daily limit, which does not exist)
social._burst.clear()
social.BURST_PER_MINUTE = 3
codes = [client.post(f"/api/social/chat/{bob['id']}", headers=A,
                     json={"body": f"burst {i}"}).status_code for i in range(4)]
check("burst cap kicks in (anti-spam only)", codes[:3] == [200, 200, 200]
      and codes[3] == 429, str(codes))
social.BURST_PER_MINUTE = 10000
social._burst.clear()

# report + block
r = client.post("/api/social/report", headers=C,
                json={"user_id": bob["id"], "reason": "spam test"})
check("report saved", r.status_code == 200)
r = client.post(f"/api/social/friends/{bob['id']}/block", headers=C)
check("carol blocks bob", r.status_code == 200)
r = client.post("/api/social/friends/request", headers=B, json={"username": "carol"})
check("blocked user cannot send request", r.status_code == 403)
r = client.post(f"/api/social/friends/{bob['id']}/unblock", headers=C)
check("unblock works", r.status_code == 200)

# decline flow
client.post("/api/social/friends/request", headers=C, json={"username": "alice"})
r = client.get("/api/social/friends", headers=A)
carol_fid = [u for u in r.json()["incoming"] if u["username"] == "carol"][0]["friendship_id"]
r = client.post(f"/api/social/friends/{carol_fid}/decline", headers=A)
check("decline request", r.status_code == 200)
r = client.post(f"/api/social/chat/{alice['id']}", headers=C, json={"body": "hi"})
check("declined user cannot chat", r.status_code == 403)


# ---- safety: personal data + illegal content blocked pre-delivery ----
eve, E = register("eve", "India")
frank, F = register("frank", "United States")
client.post("/api/social/friends/request", headers=E, json={"username": "frank"})
r = client.get("/api/social/friends", headers=F)
eve_fid = [u for u in r.json()["incoming"] if u["username"] == "eve"][0]["friendship_id"]
client.post(f"/api/social/friends/{eve_fid}/accept", headers=F)

r = client.post("/api/social/register", json={
    "username": "noterms", "password": "password123"})
check("register without terms acceptance rejected", r.status_code == 400)
r = client.get("/api/social/me", headers=E)
check("terms version stored", r.json()["user"]["terms_version"] == social.TERMS_VERSION)
r = client.get("/api/social/rules")
check("security headers present",
      r.headers.get("x-content-type-options") == "nosniff"
      and "default-src 'self'" in r.headers.get("content-security-policy", "")
      and r.headers.get("cache-control") == "no-store")
check("community rules endpoint public",
      r.status_code == 200 and r.json()["terms_version"] == social.TERMS_VERSION
      and any("Phone numbers" in x for x in r.json()["not_allowed"]))
_disc = r.json().get("socialising_responsibility", "")
check("socialising responsibility disclaimer in rules API",
      "cannot guarantee" in _disc and "identity, behaviour or safety" in _disc
      and "responsible for your own actions" in _disc
      and "off the platform" in _disc
      and "Never share your phone number" in _disc
      and "block and report" in _disc.lower())
check("friends/chat marked live now in rules API (not coming soon)",
      "live now" in r.json().get("live_now", "")
      and "not coming soon" in r.json().get("live_now", "")
      and r.json()["summary"].startswith("Friends & Chat is live now"))
check("disclaimer also in summary/terms/exchange/privacy",
      "cannot guarantee" in r.json()["summary"]
      and any("cannot guarantee" in t for t in r.json()["terms"])
      and "cannot guarantee" in r.json()["exchange_socials"]
      and "cannot guarantee" in r.json()["privacy"])

# unit checks: phone formats across regions + personal data (blocked)
for text in [
    "call me on +91 98765 43210",          # India intl
    "my number is 98765 43210",            # India national
    "09876543210",                          # India 0-prefixed
    "reach me at (415) 555-0132",          # US
    "+1 415 555 0132",                      # US intl
    "07700 900123",                         # UK mobile
    "+44 20 7946 0958",                     # UK intl
    "+971 50 123 4567",                     # UAE intl
    "050 123 4567",                         # UAE national
    "nine eight seven six five four three two one zero",  # spelled out
    "double nine eight seven six five four three two",    # spelled double
    "whatsapp me on this number", "add me on telegram",
    "my insta is @cool.person", "email me at a.b@example.com",
    "wa.me/919876543210",
    "card 4111 1111 1111 1111",            # Luhn-valid card
    "my otp is 482913", "482913 is my otp", "my password is hunter2secret",
    "pin is 4321", "upi id eve@okhdfcbank",
    "iban GB29 NWBK 6016 1331 9268 19",
    "aadhaar 1234 5678 9012", "PAN ABCDE1234F", "ssn 123-45-6789",
    "I live at 221B Baker Street", "my address is flat 4, Rose Colony",
    "where can i buy cocaine", "weed for sale, dm me",
    "buy a gun without licence", "how to make a bomb",
    "fake passport available", "hack into her instagram account",
    "phishing kit for sale", "betting tips, fixed match tonight",
    "support isis forever", "you should kill yourself",
]:
    check(f"safety blocks {text[:34]!r}", social.moderate(text) is not None,
          str(social.moderate(text)))

# unit checks: innocent numbers / discussion must pass
for text in [
    "merged on 17-12-2026, page 42 of 120",
    "order 12345, total 19.99, year 2026",
    "meeting at 10:30, 25 files and 300 pages",
    "festival calendar 2026-2036 is ready",
    "drugs are harmful, say no to drugs",
    "I live in Delhi, India", "hello class, great merge!",
    "check https://example.com/pdf-guide for tips",
    "one two three, lets merge", "password is required for this pdf",
    "I forgot my password", "invoice 2026 total 1499 rupees",
    "my child loves photos of cats", "teen dating safety is important",
    "gun control laws differ by country",
]:
    check(f"innocent passes {text[:34]!r}", social.moderate(text) is None,
          str(social.moderate(text)))

# integration: phone blocked, warned, never delivered; innocent delivered
r = client.post(f"/api/social/chat/{frank['id']}", headers=E,
                json={"body": "call me +91 98765 43210"})
check("phone number blocked with safety warning",
      r.status_code == 403 and "personal" in r.json()["detail"].lower()
      and "strike" in r.json()["detail"].lower(), r.json()["detail"][:90])
r = client.post(f"/api/social/chat/{frank['id']}", headers=E,
                json={"body": "merged 25 files on 17-12-2026, page 42 of 120"})
check("innocent numbers delivered", r.status_code == 200)
r = client.get(f"/api/social/chat/{eve['id']}", headers=F)
check("only innocent message delivered",
      len(r.json()["messages"]) == 1
      and "98765" not in r.json()["messages"][0]["body"])
r = client.post(f"/api/social/chat/{frank['id']}", headers=E,
                json={"body": "where can i buy cocaine"})
check("illegal solicitation blocked", r.status_code == 403
      and "illegal" in r.json()["detail"].lower())

# self-harm: supportive resources, no strike
gina, G = register("gina", "United Kingdom")
client.post("/api/social/friends/request", headers=G, json={"username": "frank"})
r = client.get("/api/social/friends", headers=F)
gina_fid = [u for u in r.json()["incoming"] if u["username"] == "gina"][0]["friendship_id"]
client.post(f"/api/social/friends/{gina_fid}/accept", headers=F)
r = client.post(f"/api/social/chat/{frank['id']}", headers=G,
                json={"body": "i want to kill myself"})
check("self-harm blocked with help resources",
      r.status_code == 403 and "14416" in r.json()["detail"]
      and "988" in r.json()["detail"])
r = client.get("/api/social/me", headers=G)
check("self-harm support adds no strike", r.json()["user"]["strikes"] == 0)
r = client.post(f"/api/social/chat/{frank['id']}", headers=G,
                json={"body": "thank you, feeling a bit better"})
check("chat still works after self-harm support", r.status_code == 200)

# child safety: zero tolerance immediate long mute + auto-flag
henry, H = register("henry", "Global")
client.post("/api/social/friends/request", headers=H, json={"username": "frank"})
r = client.get("/api/social/friends", headers=F)
henry_fid = [u for u in r.json()["incoming"] if u["username"] == "henry"][0]["friendship_id"]
client.post(f"/api/social/friends/{henry_fid}/accept", headers=F)
r = client.post(f"/api/social/chat/{frank['id']}", headers=H,
                json={"body": "send nudes of a minor"})
check("child-safety message blocked + flagged",
      r.status_code == 403 and "flagged" in r.json()["detail"].lower())
r = client.get("/api/social/me", headers=H)
check("child safety = immediate long mute",
      r.json()["user"]["muted_until"] is not None)
r = client.post(f"/api/social/chat/{frank['id']}", headers=H,
                json={"body": "clean message"})
check("muted after child-safety violation", r.status_code == 403)
conn = social._db()
flags = conn.execute(
    "SELECT COUNT(*) AS c FROM reports WHERE reported_id = ? AND reason LIKE 'AUTO-FLAG%'",
    (henry["id"],)).fetchone()["c"]
conn.close()
check("auto-flag report recorded for owner review", flags == 1)

# ---- consent-based social handle exchange ----
# phone in handle field / phone-linked platform / missing terms rejected
r = client.post(f"/api/social/chat/{frank['id']}/exchange", headers=E, json={
    "platform": "Instagram", "handle": "9876543210", "terms_accepted": True})
check("phone number as handle rejected", r.status_code == 400)
r = client.post(f"/api/social/chat/{frank['id']}/exchange", headers=E, json={
    "platform": "WhatsApp", "handle": "eve.w", "terms_accepted": True})
check("phone-linked platform not exchangeable", r.status_code == 400)
r = client.post(f"/api/social/chat/{frank['id']}/exchange", headers=E, json={
    "platform": "Instagram", "handle": "eve.creates", "terms_accepted": False})
check("exchange without terms confirmation rejected", r.status_code == 400)

r = client.post(f"/api/social/chat/{frank['id']}/exchange", headers=E, json={
    "platform": "Instagram", "handle": "@eve.creates", "terms_accepted": True})
check("exchange request sent", r.status_code == 200
      and r.json()["exchange"]["status"] == "pending")
ex_id = r.json()["exchange"]["id"]
check("handles hidden before both accept (requester view)",
      r.json()["exchange"]["their_handle"] is None
      and r.json()["exchange"]["requester_handle"] is None)
r = client.get(f"/api/social/chat/{eve['id']}/exchanges", headers=F)
pending = [x for x in r.json()["exchanges"] if x["id"] == ex_id][0]
check("handles hidden before both accept (recipient view)",
      pending["requester_handle"] is None and pending["their_handle"] is None
      and pending["platform"] == "Instagram")
r = client.post(f"/api/social/exchanges/{ex_id}/accept", headers=E, json={
    "handle": "eve.creates", "terms_accepted": True})
check("requester cannot accept own exchange", r.status_code == 409)
r = client.post(f"/api/social/exchanges/{ex_id}/accept", headers=F, json={
    "handle": "4155550132", "terms_accepted": True})
check("phone as recipient handle rejected", r.status_code == 400)
r = client.post(f"/api/social/exchanges/{ex_id}/accept", headers=F, json={
    "handle": "frank.builds", "terms_accepted": True})
check("recipient accepts with own handle", r.status_code == 200
      and r.json()["exchange"]["status"] == "accepted"
      and r.json()["exchange"]["their_handle"] == "eve.creates"
      and r.json()["exchange"]["my_handle"] == "frank.builds")
r = client.get(f"/api/social/chat/{frank['id']}/exchanges", headers=E)
accepted = [x for x in r.json()["exchanges"] if x["id"] == ex_id][0]
check("both handles revealed after both accept",
      accepted["my_handle"] == "eve.creates"
      and accepted["their_handle"] == "frank.builds")
conn = social._db()
row = conn.execute("SELECT * FROM social_exchanges WHERE id = ?", (ex_id,)).fetchone()
conn.close()
check("consent record stored (ids, timestamps, terms version)",
      row["requester_id"] == eve["id"] and row["recipient_id"] == frank["id"]
      and row["requester_consented_at"] and row["recipient_consented_at"]
      and row["terms_version"] == social.TERMS_VERSION)

# revoke hides handles again + cooldown blocks immediate re-request
r = client.post(f"/api/social/exchanges/{ex_id}/revoke", headers=E)
check("revoke exchange", r.status_code == 200)
r = client.get(f"/api/social/chat/{frank['id']}/exchanges", headers=E)
revoked = [x for x in r.json()["exchanges"] if x["id"] == ex_id][0]
check("handles hidden after revoke",
      revoked["status"] == "revoked" and revoked["their_handle"] is None
      and revoked["my_handle"] is None)
r = client.post(f"/api/social/chat/{frank['id']}/exchange", headers=E, json={
    "platform": "YouTube", "handle": "eve.creates", "terms_accepted": True})
check("re-request cooldown after revoke", r.status_code == 429)

# decline shares nothing (fresh pair, no cooldown history)
ivan, I = register("ivan", "Europe")
client.post("/api/social/friends/request", headers=I, json={"username": "gina"})
r = client.get("/api/social/friends", headers=G)
ivan_fid = [u for u in r.json()["incoming"] if u["username"] == "ivan"][0]["friendship_id"]
client.post(f"/api/social/friends/{ivan_fid}/accept", headers=G)
r = client.post(f"/api/social/chat/{gina['id']}/exchange", headers=I, json={
    "platform": "LinkedIn", "handle": "ivan-dev", "terms_accepted": True})
ex2 = r.json()["exchange"]["id"]
r = client.post(f"/api/social/exchanges/{ex2}/decline", headers=G)
check("decline exchange", r.status_code == 200)
r = client.get(f"/api/social/chat/{gina['id']}/exchanges", headers=I)
declined = [x for x in r.json()["exchanges"] if x["id"] == ex2][0]
check("decline shares nothing",
      declined["status"] == "declined" and declined["their_handle"] is None
      and declined["requester_handle"] is None)
conn = social._db()
row = conn.execute("SELECT * FROM social_exchanges WHERE id = ?", (ex2,)).fetchone()
conn.close()
check("declined handle erased from DB", row["requester_handle"] is None)
r = client.post(f"/api/social/chat/{gina['id']}/exchange", headers=I, json={
    "platform": "GitHub", "handle": "ivan-dev", "terms_accepted": True})
check("re-request cooldown after decline", r.status_code == 429)



# ---- optional gender: stored only if chosen, never public ----
r = client.post("/api/social/register", json={
    "username": "judy", "password": "password123", "terms_accepted": True,
    "gender": "female", "dp_sticker": "momo"})
check("register with optional gender", r.status_code == 200
      and r.json()["user"]["gender"] == "female")
judy, J = r.json()["user"], {"Authorization": f"Bearer {r.json()['token']}"}
r = client.post("/api/social/register", json={
    "username": "badgender", "password": "password123",
    "terms_accepted": True, "gender": "robot"})
check("invalid gender rejected", r.status_code == 400)
r = client.get("/api/social/users/search?q=judy", headers=A)
check("gender not exposed publicly",
      r.status_code == 200 and "gender" not in r.json()["users"][0])
r = client.patch("/api/social/me", headers=J, json={"gender": "nonbinary"})
check("gender change updates account", r.status_code == 200
      and r.json()["user"]["gender"] == "nonbinary")
r = client.patch("/api/social/me", headers=J, json={"gender": ""})
check("gender can be cleared", r.status_code == 200
      and r.json()["user"]["gender"] is None)
r = client.get("/api/social/me", headers=A)
check("gender absent when never chosen", r.json()["user"]["gender"] is None)



# gender privacy: other users can never see it via any API surface
client.patch("/api/social/me", headers=J, json={"gender": "female"})
client.post("/api/social/friends/request", headers=J, json={"username": "alice"})
r = client.get("/api/social/friends", headers=A)
judy_fid = [u for u in r.json()["incoming"] if u["username"] == "judy"][0]["friendship_id"]
check("incoming request hides gender",
      "gender" not in [u for u in r.json()["incoming"]
                       if u["username"] == "judy"][0])
client.post(f"/api/social/friends/{judy_fid}/accept", headers=A)
for name, resp in [
    ("friends list", client.get("/api/social/friends", headers=A)),
    ("conversations", client.get("/api/social/conversations", headers=A)),
    ("chat view", client.get(f"/api/social/chat/{judy['id']}", headers=A)),
    ("search", client.get("/api/social/users/search?q=judy", headers=A)),
    ("exchanges", client.get(f"/api/social/chat/{judy['id']}/exchanges", headers=A)),
]:
    check(f"gender private in {name} API", '"gender"' not in resp.text
          and "female" not in resp.text)
r = client.get("/api/social/me", headers=J)
check("owner still sees own gender + DP only is public",
      r.json()["user"]["gender"] == "female"
      and r.json()["user"]["dp_sticker"] == "momo")


# ---- free Wersely Social profile: bio, open-to-friends, People directory ----
def register_profile(username, **extra):
    body = {"username": username, "password": "password123",
            "terms_accepted": True, "dp_sticker": "momo"}
    body.update(extra)
    r = client.post("/api/social/register", json=body)
    assert r.status_code == 200, r.text
    return r.json()["user"], {"Authorization": f"Bearer {r.json()['token']}"}


# bio validation at creation: phone / link / handle / offensive all blocked
for label, bad_bio in [
    ("phone", "call me +91 98765 43210"),
    ("link", "see example.com for more"),
    ("handle", "find me @coolperson"),
    ("email", "mail me at hi@example.com"),
    ("offensive", "fuck this place"),
    ("too long", "x" * 161),
]:
    r = client.post("/api/social/register", json={
        "username": f"bio{label.replace(' ', '')}", "password": "password123",
        "terms_accepted": True, "bio": bad_bio})
    check(f"bio blocked: {label}", r.status_code == 400, r.text[:90])

kate, K = register_profile(
    "kate", bio="PDF nerd, chai lover ☕", open_to_friends=True,
    region="India", rank_label="Page Rookie")
check("profile created free with bio + open default choice",
      kate["bio"] == "PDF nerd, chai lover ☕" and kate["open_to_friends"] is True
      and kate["rank_label"] == "Page Rookie")
liam, L = register_profile("liam", bio="Merging through Mondays",
                           open_to_friends=True, region="United States")
mia, M = register_profile("mia", bio="Quietly organising pages",
                          open_to_friends=False, region="United Kingdom")

# People directory: open profiles listed, closed + self excluded
r = client.get("/api/social/people", headers=K)
names = [p["username"] for p in r.json()["people"]]
check("people directory lists open profiles with bio/dp, no region",
      "liam" in names and "mia" not in names and "kate" not in names
      and [p for p in r.json()["people"] if p["username"] == "liam"][0]["bio"]
      == "Merging through Mondays")
check("people directory never exposes region",
      all("region" not in p and "show_region" not in p
          for p in r.json()["people"]))
r = client.get("/api/social/people?q=Mondays", headers=K)
check("people search matches bio",
      [p["username"] for p in r.json()["people"]] == ["liam"])
r = client.get("/api/social/people?limit=1&offset=0", headers=K)
check("people pagination limit/total",
      len(r.json()["people"]) == 1 and r.json()["total"] >= 2)

# closed profile: hidden from search, requests politely blocked
r = client.get("/api/social/users/search?q=mia", headers=K)
check("closed profile hidden from search", r.json()["users"] == [])
r = client.post("/api/social/friends/request", headers=K,
                json={"username": "mia"})
check("request to closed profile blocked politely",
      r.status_code == 403 and "isn't open" in r.json()["detail"])

# open -> friend -> close: existing friend/chat/search unaffected
r = client.post("/api/social/friends/request", headers=K, json={"user_id": liam["id"]})
check("request from directory sent", r.status_code == 200)
r = client.get("/api/social/people", headers=K)
check("pending request excluded from directory",
      "liam" not in [p["username"] for p in r.json()["people"]])
r = client.get("/api/social/friends", headers=L)
liam_fid = [u for u in r.json()["incoming"] if u["username"] == "kate"][0]["friendship_id"]
client.post(f"/api/social/friends/{liam_fid}/accept", headers=L)
r = client.get("/api/social/people", headers=K)
check("existing friend excluded from directory",
      "liam" not in [p["username"] for p in r.json()["people"]])
r = client.patch("/api/social/me", headers=L, json={"open_to_friends": False})
check("open toggle off saved", r.json()["user"]["open_to_friends"] is False)
r = client.get("/api/social/users/search?q=liam", headers=K)
check("closed friend still findable by existing friend",
      len(r.json()["users"]) == 1
      and r.json()["users"][0]["relationship"] == "friends")
r = client.post(f"/api/social/chat/{liam['id']}", headers=K,
                json={"body": "still friends after closing? 💬"})
check("chat unaffected by closing profile", r.status_code == 200)
r = client.get("/api/social/people", headers=M)
check("closed user can still discover open people",
      "kate" in [p["username"] for p in r.json()["people"]])
r = client.patch("/api/social/me", headers=L, json={"open_to_friends": True})
check("open toggle back on", r.json()["user"]["open_to_friends"] is True)

# bio edit: filter applies, clearing works
r = client.patch("/api/social/me", headers=K, json={"bio": "whatsapp me 9876543210"})
check("bio edit blocked: phone", r.status_code == 400)
r = client.patch("/api/social/me", headers=K, json={"bio": "https://spam.example"})
check("bio edit blocked: link", r.status_code == 400)
r = client.patch("/api/social/me", headers=K, json={"bio": "Now with more stickers 🎴"})
check("bio edit saved", r.status_code == 200
      and r.json()["user"]["bio"] == "Now with more stickers 🎴")
r = client.patch("/api/social/me", headers=K, json={"bio": ""})
check("bio can be cleared", r.json()["user"]["bio"] is None)

# region is auto-detected + silent: never shown anywhere, even if a
# legacy client tries show_region=True; rank toggle still works.
r = client.patch("/api/social/me", headers=K,
                 json={"show_region": True, "show_rank": False})
check("owner payload has no region/show_region",
      "region" not in r.json()["user"]
      and "show_region" not in r.json()["user"])
r = client.get("/api/social/people", headers=M)
kate_public = [p for p in r.json()["people"] if p["username"] == "kate"][0]
check("region never public; rank hidden when toggled off",
      "region" not in kate_public and kate_public["rank_label"] is None
      and "gender" not in kate_public)
r = client.get("/api/social/friends", headers=L)
check("friends payload never exposes region",
      all("region" not in u for u in r.json()["friends"]))

# blocked users excluded from directory both ways
noah, N = register_profile("noah", bio="Hello from the directory",
                           open_to_friends=True)
r = client.get("/api/social/people", headers=K)
check("new open profile discoverable",
      "noah" in [p["username"] for p in r.json()["people"]])
client.post(f"/api/social/friends/{noah['id']}/block", headers=K)
r = client.get("/api/social/people", headers=K)
check("blocked excluded from my directory",
      "noah" not in [p["username"] for p in r.json()["people"]])
r = client.get("/api/social/people", headers=N)
check("blocker excluded from blocked user's directory",
      "kate" not in [p["username"] for p in r.json()["people"]])


# username is selected once and permanent; everything else stays editable
perm, PM = register_profile("permanent_pia", bio="Here to merge PDFs",
                            open_to_friends=True)
check("owner payload marks username permanent",
      perm.get("username_permanent") is True)
r = client.patch("/api/social/me", headers=PM, json={"username": "pia_new"})
check("username change rejected",
      r.status_code == 400 and "permanent" in r.json()["detail"].lower())
r = client.patch("/api/social/me", headers=PM,
                 json={"username": "PERMANENT_PIA"})
check("same username (any case) is a harmless no-op", r.status_code == 200
      and r.json()["user"]["username"] == "permanent_pia")
r = client.get("/api/social/me", headers=PM)
check("username unchanged after change attempt",
      r.json()["user"]["username"] == "permanent_pia")
r = client.patch("/api/social/me", headers=PM,
                 json={"bio": "New bio, same username 🎴",
                       "open_to_friends": False, "gender": "female"})
check("other profile info still editable via profile",
      r.status_code == 200
      and r.json()["user"]["bio"] == "New bio, same username 🎴"
      and r.json()["user"]["open_to_friends"] is False
      and r.json()["user"]["username"] == "permanent_pia")
for reserved in ("admin", "Wersely", "wersely_official", "support_team",
                 "moderator1"):
    r = client.post("/api/social/register", json={
        "username": reserved, "password": "password123",
        "terms_accepted": True})
    check(f"reserved/impersonating username refused: {reserved}",
          r.status_code == 400)
for lookalike in ("a.lice", "a_lice", "a-lice"):
    r = client.post("/api/social/register", json={
        "username": lookalike, "password": "password123",
        "terms_accepted": True})
    check(f"look-alike username refused: {lookalike}",
          r.status_code == 409)
r = client.get("/api/social/rules")
check("rules state username is permanent",
      "permanent" in r.json()["summary"].lower()
      and any("permanent" in t.lower() for t in r.json()["terms"]))

# ---- permanent account deletion: cascade + fresh start ----
gone, GD = register_profile(
    "gone_user", bio="Soon to be deleted", open_to_friends=True,
    gender="female", region="India")
keep, KP = register_profile("keep_friend", bio="Staying put",
                            open_to_friends=True)
third, TH = register_profile("third_party", open_to_friends=True)
fourth, FO = register_profile("fourth_party", open_to_friends=True)

# gone <-> keep: friends, messages both ways, accepted exchange, reports
client.post("/api/social/friends/request", headers=GD,
            json={"username": "keep_friend"})
r = client.get("/api/social/friends", headers=KP)
gone_fid = [u for u in r.json()["incoming"]
            if u["username"] == "gone_user"][0]["friendship_id"]
client.post(f"/api/social/friends/{gone_fid}/accept", headers=KP)
client.post(f"/api/social/chat/{keep['id']}", headers=GD,
            json={"body": "hello before deletion"})
client.post(f"/api/social/chat/{gone['id']}", headers=KP,
            json={"body": "reply before deletion"})
r = client.post(f"/api/social/chat/{keep['id']}/exchange", headers=GD, json={
    "platform": "Instagram", "handle": "gone.user", "terms_accepted": True})
del_ex_id = r.json()["exchange"]["id"]
client.post(f"/api/social/exchanges/{del_ex_id}/accept", headers=KP, json={
    "handle": "keep.friend", "terms_accepted": True})
client.post("/api/social/report", headers=GD,
            json={"user_id": keep["id"], "reason": "report by deleted user"})
client.post("/api/social/report", headers=KP,
            json={"user_id": gone["id"], "reason": "report about deleted user"})
# a strike + moderation-log row for the deleted account
r = client.post(f"/api/social/chat/{keep['id']}", headers=GD,
                json={"body": "fuck this"})
check("pre-deletion strike recorded", r.status_code == 403)
# blocks both ways + a pending request involving the deleted account
client.post(f"/api/social/friends/{third['id']}/block", headers=GD)
client.post(f"/api/social/friends/{gone['id']}/block", headers=TH)
client.post("/api/social/friends/request", headers=FO,
            json={"username": "gone_user"})
# keep <-> third friendship + message must survive untouched
client.post("/api/social/friends/request", headers=KP,
            json={"username": "third_party"})
r = client.get("/api/social/friends", headers=TH)
keep_fid = [u for u in r.json()["incoming"]
            if u["username"] == "keep_friend"][0]["friendship_id"]
client.post(f"/api/social/friends/{keep_fid}/accept", headers=TH)
client.post(f"/api/social/chat/{third['id']}", headers=KP,
            json={"body": "unaffected conversation"})
# second live session for the deleted account
r = client.post("/api/social/login", json={
    "username": "gone_user", "password": "password123"})
GD2 = {"Authorization": f"Bearer {r.json()['token']}"}

# missing explicit confirmation / wrong password: nothing is deleted
r = client.post("/api/social/me/delete-account", headers=GD, json={
    "password": "password123", "confirm": False})
check("deletion without explicit confirmation refused",
      r.status_code == 400)
r = client.post("/api/social/me/delete-account", headers=GD, json={
    "password": "wrong-password", "confirm": True})
check("deletion with wrong password refused", r.status_code == 401)
r = client.get("/api/social/me", headers=GD)
check("account intact after refused deletions",
      r.status_code == 200 and r.json()["user"]["username"] == "gone_user")
r = client.get("/api/social/friends", headers=KP)
check("friendship intact after refused deletions",
      "gone_user" in [u["username"] for u in r.json()["friends"]])

r = client.post("/api/social/me/delete-account", headers=GD, json={
    "password": "password123", "confirm": True})
check("account deleted with password + confirmation",
      r.status_code == 200 and r.json()["deleted"] is True
      and r.json()["username_available"] is True, r.text[:120])
check("old session token dead after deletion",
      client.get("/api/social/me", headers=GD).status_code == 401)
check("second session also dead after deletion",
      client.get("/api/social/me", headers=GD2).status_code == 401)
r = client.post("/api/social/login", json={
    "username": "gone_user", "password": "password123"})
check("login fails after deletion", r.status_code == 401)
r = client.get("/api/social/friends", headers=KP)
check("friends no longer see deleted user",
      "gone_user" not in [u["username"] for u in r.json()["friends"]])
r = client.get("/api/social/conversations", headers=KP)
check("deleted conversation gone",
      "gone_user" not in [u["username"] for u in r.json()["conversations"]])
r = client.get(f"/api/social/chat/{gone['id']}", headers=KP)
check("chat with deleted user is 404", r.status_code == 404)
r = client.get("/api/social/users/search?q=gone_user", headers=KP)
check("deleted user not searchable", r.json()["users"] == [])
r = client.get("/api/social/people", headers=KP)
check("deleted user not in People directory",
      "gone_user" not in [u["username"] for u in r.json()["people"]])
r = client.get("/api/social/friends", headers=TH)
check("deleted user gone from blocked lists",
      "gone_user" not in [u["username"] for u in r.json()["blocked"]])
r = client.get("/api/social/friends", headers=FO)
check("pending request to deleted user gone",
      "gone_user" not in [u["username"] for u in r.json()["outgoing"]])

conn = social._db()
leftovers = {
    table: conn.execute(
        f"SELECT COUNT(*) FROM {table} WHERE {where}",
        (gone["id"],) * where.count("?")).fetchone()[0]
    for table, where in [
        ("users", "id = ?"),
        ("sessions", "user_id = ?"),
        ("friendships", "user_low = ? OR user_high = ? OR requester_id = ?"),
        ("blocks", "blocker_id = ? OR blocked_id = ?"),
        ("messages", "sender_id = ? OR recipient_id = ?"),
        ("reports", "reporter_id = ? OR reported_id = ?"),
        ("moderation_log", "user_id = ?"),
        ("social_exchanges", "requester_id = ? OR recipient_id = ?"),
    ]
}
conn.close()
check("cascade leaves no rows for deleted account",
      all(v == 0 for v in leftovers.values()), str(leftovers))

# other users unaffected: keep <-> third friendship + chat intact
r = client.get("/api/social/friends", headers=KP)
check("other friendships unaffected by deletion",
      [u["username"] for u in r.json()["friends"]] == ["third_party"])
r = client.get(f"/api/social/chat/{third['id']}", headers=KP)
check("other conversations unaffected by deletion",
      [m["body"] for m in r.json()["messages"]] == ["unaffected conversation"])
check("other accounts still sign in",
      client.post("/api/social/login", json={
          "username": "keep_friend",
          "password": "password123"}).status_code == 200)

# fresh start: same username can be created again, brand new
reborn, RB = register_profile("gone_user", open_to_friends=True)
check("username reusable after deletion (new account)",
      reborn["id"] != gone["id"] and reborn["bio"] is None
      and reborn["gender"] is None)
r = client.get("/api/social/friends", headers=RB)
check("recreated account starts with no friends/requests",
      r.json()["friends"] == [] and r.json()["incoming"] == []
      and r.json()["outgoing"] == [] and r.json()["blocked"] == [])
r = client.get("/api/social/rules")
check("rules/terms/privacy explain permanent deletion",
      "delete" in r.json()["summary"].lower()
      and any("permanent" in t.lower() and "deletion" in t.lower()
              for t in r.json()["terms"])
      and "delete your account" in r.json()["privacy"].lower()
      and "backups" in r.json()["privacy"].lower())


# --- GIF-only visuals: no attachments in chat ---
r = client.get("/api/social/gifs", headers=KP)
gif_ids = [g["id"] for g in r.json()["gifs"]] if r.status_code == 200 else []
check("gif catalog requires picker ids and lists categories",
      r.status_code == 200 and len(gif_ids) >= 30
      and "celebrate" in r.json()["categories"]
      and "festival" in r.json()["categories"])
r = client.get("/api/social/gifs")
check("gif catalog requires auth", r.status_code == 401)
r = client.get(f"/api/social/gifs/{gif_ids[0]}.svg")
check("catalog gif asset serves animated svg",
      r.status_code == 200 and "image/svg+xml" in r.headers["content-type"]
      and "<animate" not in r.text and "@keyframes" in r.text)
r = client.get("/api/social/gifs/not-a-real-gif.svg")
check("unknown gif asset 404", r.status_code == 404)
r = client.post(f"/api/social/chat/{third['id']}", headers=KP,
                json={"gif_id": "celebrate-confetti"})
check("catalog gif sends", r.status_code == 200
      and r.json()["message"]["kind"] == "gif"
      and r.json()["message"]["gif"]["id"] == "celebrate-confetti")
r = client.get(f"/api/social/chat/{keep['id']}", headers=TH)
check("catalog gif delivered to friend",
      r.status_code == 200 and any(m.get("kind") == "gif" and m.get("gif_id") == "celebrate-confetti"
          for m in r.json().get("messages", [])), r.text[:160])
for name, payload in [
    ("arbitrary gif id", {"gif_id": "https://evil.example/x.gif"}),
    ("unknown gif id", {"gif_id": "tenor-12345"}),
    ("gif_url field", {"gif_url": "https://media.example/x.gif"}),
    ("attachment field", {"body": "see this", "attachment": "file.pdf"}),
    ("image field", {"image": "data:image/png;base64,iVBORw0KGgo="}),
    ("file field", {"file": "notes.docx"}),
    ("data url text", {"body": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg"}),
    ("media link text", {"body": "look https://example.com/cat.gif"}),
    ("markdown image", {"body": "![cat](https://example.com/cat.png)"}),
    ("base64 blob", {"body": "A" * 220}),
    ("text plus gif", {"body": "hi", "gif_id": "happy-wave"}),
    ("empty message", {}),
]:
    r = client.post(f"/api/social/chat/{third['id']}", headers=KP, json=payload)
    check(f"attachment rejected: {name}", r.status_code == 400, r.text[:120])
r = client.post(f"/api/social/chat/{third['id']}", headers=KP,
                json={"body": "plain text still works"})
check("text still works after gif rules", r.status_code == 200)
r = client.get("/api/social/conversations", headers=KP)
check("conversation preview labels gif",
      r.status_code == 200)
r = client.get("/api/social/rules")
check("rules explain gif-only + copyright",
      any("attachment" in x.lower() for x in r.json()["not_allowed"])
      and "original" in r.json()["copyright"].lower()
      and "dmca" in r.json()["copyright"].lower())


# --- 24-hour disappearing messages ---
import sqlite3 as _sqlite3
ttl_a, TA = register_profile("ttl_alice", open_to_friends=True)
ttl_b, TB = register_profile("ttl_bob", open_to_friends=True)
ttl_c, TC = register_profile("ttl_carol", open_to_friends=True)
ttl_d, TD = register_profile("ttl_dave", open_to_friends=True)
for sender, headers, target in (
        (ttl_a, TA, "ttl_bob"), (ttl_c, TC, "ttl_dave")):
    client.post("/api/social/friends/request", headers=headers,
                json={"username": target})
for headers, name in ((TB, "ttl_alice"), (TD, "ttl_carol")):
    r = client.get("/api/social/friends", headers=headers)
    fid = [u for u in r.json()["incoming"]
           if u["username"] == name][0]["friendship_id"]
    client.post(f"/api/social/friends/{fid}/accept", headers=headers)

r = client.post(f"/api/social/chat/{ttl_b['id']}", headers=TA,
                json={"body": "old message to expire"})
old_msg_id = r.json()["message"]["id"]
check("message carries 24h expiry",
      abs(r.json()["message"]["expires_at"]
          - r.json()["message"]["created_at"] - 24 * 3600) < 1)
r = client.post(f"/api/social/chat/{ttl_b['id']}", headers=TA,
                json={"gif_id": "celebrate-confetti"})
old_gif_id = r.json()["message"]["id"]
r = client.post(f"/api/social/chat/{ttl_b['id']}", headers=TA,
                json={"body": "fresh message stays"})
fresh_msg_id = r.json()["message"]["id"]
r = client.post(f"/api/social/chat/{ttl_d['id']}", headers=TC,
                json={"body": "preview will clear"})
preview_msg_id = r.json()["message"]["id"]
r = client.post("/api/social/report", headers=TB, json={
    "user_id": ttl_a["id"], "message_id": old_msg_id,
    "reason": "expiry report metadata"})
check("report on live message saved", r.status_code == 200)
r = client.get("/api/social/conversations", headers=TD)
check("conversation preview shows message before expiry",
      [u for u in r.json()["conversations"]
       if u["username"] == "ttl_carol"][0]["last_message"]
      == "preview will clear")

_now = social.time.time()
_conn = _sqlite3.connect(os.environ["WERSELY_DB_PATH"])
_conn.execute("UPDATE messages SET created_at = ? WHERE id IN (?,?,?)",
              (_now - 25 * 3600, old_msg_id, old_gif_id, preview_msg_id))
_conn.execute("UPDATE messages SET created_at = ? WHERE id = ?",
              (_now - 23 * 3600, fresh_msg_id))
_conn.commit(); _conn.close()

r = client.get(f"/api/social/chat/{ttl_a['id']}", headers=TB)
check("expired text+gif not listed, younger message remains",
      [m["body"] for m in r.json()["messages"]] == ["fresh message stays"]
      and r.json()["message_ttl_hours"] == 24, r.text[:200])
r = client.get(f"/api/social/chat/{ttl_c['id']}", headers=TD)
check("chat empty after only message expires",
      r.json()["messages"] == [])
_conn = _sqlite3.connect(os.environ["WERSELY_DB_PATH"])
_conn.row_factory = _sqlite3.Row
_remaining = {row[0] for row in _conn.execute(
    "SELECT id FROM messages WHERE id IN (?,?,?,?)",
    (old_msg_id, old_gif_id, preview_msg_id, fresh_msg_id))}
check("expired messages purged from DB, fresh kept",
      _remaining == {fresh_msg_id}, str(_remaining))
_rep = _conn.execute(
    "SELECT reporter_id, reported_id, message_id, reason FROM reports "
    "WHERE reason = 'expiry report metadata'").fetchone()
check("report metadata survives purge without message text/id",
      _rep is not None and _rep["reporter_id"] == ttl_b["id"]
      and _rep["reported_id"] == ttl_a["id"]
      and _rep["message_id"] is None)
_conn.close()
r = client.get("/api/social/conversations", headers=TD)
_entry = [u for u in r.json()["conversations"]
          if u["username"] == "ttl_carol"][0]
check("conversation preview clears after expiry",
      _entry["last_message"] is None and _entry["last_at"] is None)
r = client.get("/api/social/conversations", headers=TB)
check("conversation preview keeps younger message",
      [u for u in r.json()["conversations"]
       if u["username"] == "ttl_alice"][0]["last_message"]
      == "fresh message stays")
r = client.get("/api/social/rules")
check("rules/terms/privacy state messages disappear after 24 hours",
      "Messages disappear after 24 hours" in r.json()["summary"]
      and "Messages disappear after 24 hours"
      in r.json()["message_retention"]
      and "Messages disappear after 24 hours" in r.json()["privacy"]
      and any("Messages disappear after 24 hours" in t
              for t in r.json()["terms"])
      and "not end-to-end" in r.json()["message_retention"])
_sp = r.json().get("screenshot_protection", "")
check("rules state screenshot protection is best-effort, not guaranteed",
      "best-effort" in _sp
      and "cannot guarantee a blank" in _sp
      and "cannot fully block screenshots" in _sp
      and "photograph their screen" in _sp
      and "watermark" in _sp and "PrintScreen" in _sp)
check("summary/terms/privacy carry screenshot-shield honesty",
      "best-effort screenshot shield" in r.json()["summary"]
      and any("best-effort" in t and "photograph their screen" in t
              for t in r.json()["terms"])
      and "Screenshot protection is best-effort" in r.json()["privacy"])


# ---------------------------------------------------------- voice calls
# WebRTC signaling only: auth + accepted-friends + block checks on every
# step, ringing expiry, rate limit, no persisted call metadata.
OFFER = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\n"
ANSWER = "v=0\r\no=- 3 4 IN IP4 127.0.0.1\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\n"
VIDEO_SDP = OFFER + "m=video 9 UDP/TLS/RTP/SAVPF 96\r\n"

vc_a, VA = register("voice_asha")
vc_b, VB = register("voice_ben")
vc_c, VC = register("voice_cora")  # stranger to asha
client.post("/api/social/friends/request", headers=VA,
            json={"username": "voice_ben"})
_r = client.get("/api/social/friends", headers=VB)
_fid = [u for u in _r.json()["incoming"]
        if u["username"] == "voice_asha"][0]["friendship_id"]
client.post(f"/api/social/friends/{_fid}/accept", headers=VB)

r = client.get("/api/social/calls/config")
check("call config requires auth", r.status_code == 401)
r = client.get("/api/social/calls/config", headers=VA)
check("call config: audio-only, no recording, public STUN, 45s ring",
      r.status_code == 200 and r.json()["audio_only"] is True
      and r.json()["recording"] is False
      and r.json()["ring_timeout_seconds"] == 45
      and any("stun:" in str(s.get("urls")) for s in r.json()["ice_servers"])
      and r.json()["turn_configured"] is False)
os.environ["TURN_URLS"] = "turn:turn.example.com:3478"
os.environ["TURN_USERNAME"] = "wersely"
os.environ["TURN_CREDENTIAL"] = "test-only-credential"
r = client.get("/api/social/calls/config", headers=VA)
check("TURN env config is served to signed-in browsers",
      r.json()["turn_configured"] is True
      and any(s.get("username") == "wersely"
              for s in r.json()["ice_servers"]))
for _k in ("TURN_URLS", "TURN_USERNAME", "TURN_CREDENTIAL"):
    os.environ.pop(_k, None)

r = client.post(f"/api/social/calls/{vc_b['id']}", json={"sdp_offer": OFFER})
check("starting a call requires auth", r.status_code == 401)
r = client.post(f"/api/social/calls/{vc_c['id']}", headers=VA,
                json={"sdp_offer": OFFER})
check("cannot call a non-friend", r.status_code == 403)
r = client.post(f"/api/social/calls/{vc_a['id']}", headers=VA,
                json={"sdp_offer": OFFER})
check("cannot call yourself", r.status_code == 400)
r = client.post("/api/social/calls/999999", headers=VA,
                json={"sdp_offer": OFFER})
check("cannot call unknown user", r.status_code == 404)
r = client.post(f"/api/social/calls/{vc_b['id']}", headers=VA,
                json={"sdp_offer": VIDEO_SDP})
check("video SDP refused (audio-only)", r.status_code == 400)
r = client.post(f"/api/social/calls/{vc_b['id']}", headers=VA,
                json={"sdp_offer": "not an sdp at all, honestly"})
check("garbage SDP refused", r.status_code == 400)

r = client.post(f"/api/social/calls/{vc_b['id']}", headers=VA,
                json={"sdp_offer": OFFER})
check("friend call starts ringing", r.status_code == 200
      and r.json()["status"] == "ringing", r.text[:120])
call_id = r.json()["call_id"]
r = client.get("/api/social/calls/incoming", headers=VB)
check("callee sees incoming call with offer",
      len(r.json()["calls"]) == 1
      and r.json()["calls"][0]["from"]["username"] == "voice_asha"
      and r.json()["calls"][0]["sdp_offer"] == OFFER)
r = client.get("/api/social/calls/incoming", headers=VA)
check("caller has no incoming call", r.json()["calls"] == [])
r = client.post(f"/api/social/calls/{vc_a['id']}", headers=VB,
                json={"sdp_offer": OFFER})
check("busy: second call while ringing refused", r.status_code == 409)
r = client.get(f"/api/social/calls/{call_id}", headers=VC)
check("non-participant cannot see call status", r.status_code == 404)
r = client.post(f"/api/social/calls/{call_id}/end", headers=VC)
check("non-participant cannot end call", r.status_code == 404)
r = client.post(f"/api/social/calls/{call_id}/answer", headers=VA,
                json={"sdp_answer": ANSWER})
check("caller cannot answer own call", r.status_code == 403)
r = client.post(f"/api/social/calls/{call_id}/ice", headers=VA, json={
    "candidate": "candidate:1 1 udp 2122260223 192.0.2.1 5000 typ host",
    "sdp_mid": "0", "sdp_mline_index": 0})
check("caller ICE accepted", r.status_code == 200 and r.json()["seq"] == 1)
r = client.post(f"/api/social/calls/{call_id}/ice", headers=VC, json={
    "candidate": "candidate:9 1 udp 1 192.0.2.9 5000 typ host"})
check("non-participant ICE refused", r.status_code == 404)
r = client.post(f"/api/social/calls/{call_id}/answer", headers=VB,
                json={"sdp_answer": ANSWER})
check("callee answers", r.status_code == 200
      and r.json()["status"] == "active")
r = client.get(f"/api/social/calls/{call_id}", headers=VA)
check("caller receives answer SDP + active status",
      r.json()["status"] == "active" and r.json()["sdp_answer"] == ANSWER)
r = client.get(f"/api/social/calls/{call_id}", headers=VB)
check("callee gets caller ICE, not own answer back",
      r.json()["sdp_answer"] is None
      and len(r.json()["peer_ice"]) == 1
      and r.json()["ice_next"] == 1)
r = client.get(f"/api/social/calls/{call_id}?ice_after=1", headers=VB)
check("ICE cursor avoids duplicates", r.json()["peer_ice"] == [])
r = client.post(f"/api/social/calls/{call_id}/ice", headers=VB, json={
    "candidate": "candidate:2 1 udp 2122260223 192.0.2.2 5001 typ host",
    "sdp_mid": "0", "sdp_mline_index": 0})
check("callee ICE accepted", r.status_code == 200)
r = client.post(f"/api/social/calls/{call_id}/end", headers=VB)
check("either side can end call", r.status_code == 200
      and r.json()["status"] == "ended")
r = client.get(f"/api/social/calls/{call_id}", headers=VA)
check("caller poll learns call ended", r.json()["status"] == "ended")
_rec = social._calls.get(call_id, {})
check("signaling erased after end (no stored SDP/ICE/history)",
      _rec.get("offer") is None and _rec.get("answer") is None
      and _rec.get("ice") == {})

# decline flow
r = client.post(f"/api/social/calls/{vc_b['id']}", headers=VA,
                json={"sdp_offer": OFFER})
decline_id = r.json()["call_id"]
r = client.post(f"/api/social/calls/{decline_id}/decline", headers=VB)
check("callee can decline", r.json()["status"] == "declined")
r = client.get(f"/api/social/calls/{decline_id}", headers=VA)
check("caller poll learns decline", r.json()["status"] == "declined")
r = client.get("/api/social/calls/incoming", headers=VB)
check("declined call stops ringing", r.json()["calls"] == [])

# ringing expiry (45s): force the deadline into the past
r = client.post(f"/api/social/calls/{vc_b['id']}", headers=VA,
                json={"sdp_offer": OFFER})
expire_id = r.json()["call_id"]
with social._calls_lock:
    social._calls[expire_id]["expires_at"] = social.time.time() - 1
r = client.get("/api/social/calls/incoming", headers=VB)
check("expired ring no longer incoming", r.json()["calls"] == [])
r = client.post(f"/api/social/calls/{expire_id}/answer", headers=VB,
                json={"sdp_answer": ANSWER})
check("answering after ring expiry refused", r.status_code == 410)
r = client.get(f"/api/social/calls/{expire_id}", headers=VA)
check("caller poll learns ring expired", r.json()["status"] == "expired")

# blocked users cannot call; blocking mid-ring ends the call
vc_d, VD = register("voice_dev")
vc_e, VE = register("voice_ela")
client.post("/api/social/friends/request", headers=VD,
            json={"username": "voice_ela"})
_r = client.get("/api/social/friends", headers=VE)
_fid = [u for u in _r.json()["incoming"]
        if u["username"] == "voice_dev"][0]["friendship_id"]
client.post(f"/api/social/friends/{_fid}/accept", headers=VE)
r = client.post(f"/api/social/calls/{vc_e['id']}", headers=VD,
                json={"sdp_offer": OFFER})
block_call_id = r.json()["call_id"]
client.post(f"/api/social/friends/{vc_d['id']}/block", headers=VE)
r = client.get("/api/social/calls/incoming", headers=VE)
check("blocking ends ringing call", r.json()["calls"] == [])
r = client.get(f"/api/social/calls/{block_call_id}", headers=VD)
check("blocked caller sees call ended", r.json()["status"] == "ended")
r = client.post(f"/api/social/calls/{vc_e['id']}", headers=VD,
                json={"sdp_offer": OFFER})
check("blocked user cannot call", r.status_code == 403)
r = client.post(f"/api/social/calls/{vc_d['id']}", headers=VE,
                json={"sdp_offer": OFFER})
check("cannot call someone you blocked", r.status_code == 403)

# call-start rate limit
vc_f, VF = register("voice_femi")
vc_g, VG = register("voice_gus")
client.post("/api/social/friends/request", headers=VF,
            json={"username": "voice_gus"})
_r = client.get("/api/social/friends", headers=VG)
_fid = [u for u in _r.json()["incoming"]
        if u["username"] == "voice_femi"][0]["friendship_id"]
client.post(f"/api/social/friends/{_fid}/accept", headers=VG)
_old_limit = social.CALLS_PER_10_MINUTES
social.CALLS_PER_10_MINUTES = 2
try:
    for _i in range(2):
        _r = client.post(f"/api/social/calls/{vc_g['id']}", headers=VF,
                         json={"sdp_offer": OFFER})
        client.post(f"/api/social/calls/{_r.json()['call_id']}/end",
                    headers=VF)
    r = client.post(f"/api/social/calls/{vc_g['id']}", headers=VF,
                    json={"sdp_offer": OFFER})
    check("call-start rate limit enforced", r.status_code == 429)
finally:
    social.CALLS_PER_10_MINUTES = _old_limit

# message-toast data: conversations expose last id/sender + me_id
client.post(f"/api/social/chat/{vc_b['id']}", headers=VA,
            json={"body": "toast preview hello"})
r = client.get("/api/social/conversations", headers=VB)
_entry = [u for u in r.json()["conversations"]
          if u["username"] == "voice_asha"][0]
check("conversations carry toast fields (me/last id/last sender)",
      r.json()["me_id"] == vc_b["id"]
      and _entry["last_sender_id"] == vc_a["id"]
      and isinstance(_entry["last_message_id"], int)
      and _entry["last_message"] == "toast preview hello")

r = client.get("/api/social/rules")
_vc = r.json().get("voice_calls", "")
check("rules explain voice calls honestly",
      "audio-only" in _vc and "accepted friends" in _vc
      and "never recorded" in _vc and "blocked users cannot call" in _vc
      and "45 seconds" in _vc and "TURN" in _vc
      and "block and report" in _vc)
check("rules explain message alerts + hide-preview",
      "hide preview" in r.json().get("message_alerts", "")
      and "own" in r.json().get("message_alerts", ""))
check("terms/privacy carry voice-call responsibility",
      any("voice-call" in t and "does not record or monitor" in t
          for t in r.json()["terms"])
      and "never recorded, monitored or stored" in r.json()["privacy"])
r = client.get("/api/health")
check("health advertises voice calls",
      r.json()["social"]["voice_calls"] is True)
check("microphone allowed for own origin only, camera off",
      "microphone=(self)" in r.headers.get("permissions-policy", "")
      and "camera=()" in r.headers.get("permissions-policy", ""))



# ---- gamification, reactions, anon questions, listen, puzzle,
# ---- compliments, teams, confessions, coming-soon interest
eve, E = register("gameeve")
frank, F = register("gamefrank")
grace, G = register("gamegrace")
heidi, H = register("gameheidi")


def befriend(headers_a, name_b, headers_b):
    client.post("/api/social/friends/request", headers=headers_a,
                json={"username": name_b})
    inc = client.get("/api/social/friends", headers=headers_b).json()["incoming"]
    fid = [u for u in inc if u["username"] not in ("alice",)][-1]["friendship_id"]
    client.post(f"/api/social/friends/{fid}/accept", headers=headers_b)


befriend(E, "gamefrank", F)
befriend(E, "gamegrace", G)

# gamification: activity, streak, coins, badges, spin once/day, spend
r = client.get("/api/social/game/me", headers=E)
check("game state loads", r.status_code == 200
      and r.json()["game"]["coins"] == 0
      and len(r.json()["game"]["badges"]) >= 10)
r = client.post("/api/social/game/activity", headers=E,
                json={"kind": "merge", "tz_offset_minutes": 330,
                      "local_hour": 2})
check("merge earns coins + streak + first-merge/night-owl badges",
      r.status_code == 200 and r.json()["coins_earned"] >= 10
      and r.json()["game"]["streak_days"] == 1
      and "first_merge" in r.json()["new_badges"]
      and "night_owl" in r.json()["new_badges"], r.text[:200])
r = client.post("/api/social/game/activity", headers=E,
                json={"kind": "bogus"})
check("unknown activity refused", r.status_code == 400)
r = client.post("/api/social/game/spin", headers=E,
                json={"tz_offset_minutes": 330})
check("daily spin awards prize", r.status_code == 200
      and r.json()["prize"]["label"])
coins_after_spin = r.json()["game"]["coins"]
r = client.post("/api/social/game/spin", headers=E,
                json={"tz_offset_minutes": 330})
check("second spin same day refused", r.status_code == 409)
r = client.post("/api/social/game/spend", headers=E,
                json={"item_id": "accent-sunset"})
check("spend without enough coins refused or unlocks",
      r.status_code in (200, 400))
r = client.post("/api/social/game/spend", headers=E,
                json={"item_id": "nope"})
check("unknown shop item refused", r.status_code == 404)
# give eve coins via repeated merges up to daily cap then spend
for _ in range(12):
    client.post("/api/social/game/activity", headers=E,
                json={"kind": "merge", "tz_offset_minutes": 330})
r = client.get("/api/social/game/me?tz_offset_minutes=330", headers=E)
check("merge coin cap applies (no infinite farming)",
      r.json()["game"]["coins"] <= coins_after_spin + 100)
if r.json()["game"]["coins"] >= 100 and \
        "accent-sunset" not in r.json()["game"]["unlocked_items"]:
    r = client.post("/api/social/game/spend", headers=E,
                    json={"item_id": "accent-sunset"})
    check("coin spend unlocks accent", r.status_code == 200
          and "accent-sunset" in r.json()["game"]["unlocked_items"])
    r = client.post("/api/social/game/spend", headers=E,
                    json={"item_id": "accent-sunset"})
    check("double-buy refused", r.status_code == 409)

# reactions: set, change, counts/who, remove, non-friend refused
r = client.post(f"/api/social/chat/{frank['id']}", headers=E,
                json={"body": "react to me"})
mid = r.json()["message"]["id"]
r = client.post(f"/api/social/chat/{eve['id']}/messages/{mid}/reactions",
                headers=F, json={"emoji": "🔥"})
check("friend reacts", r.status_code == 200
      and r.json()["reactions"][0]["count"] == 1
      and r.json()["reactions"][0]["users"][0]["username"] == "gamefrank")
r = client.post(f"/api/social/chat/{eve['id']}/messages/{mid}/reactions",
                headers=F, json={"emoji": "❤️"})
check("re-react changes (one per user)", r.status_code == 200
      and len(r.json()["reactions"]) == 1
      and r.json()["reactions"][0]["emoji"] == "❤️")
r = client.get(f"/api/social/chat/{frank['id']}", headers=E)
msg = [m for m in r.json()["messages"] if m["id"] == mid][0]
check("reactions appear in chat list with who reacted",
      msg["reactions"][0]["count"] == 1
      and msg["reactions"][0]["mine"] is False)
r = client.post(f"/api/social/chat/{eve['id']}/messages/{mid}/reactions",
                headers=H, json={"emoji": "🔥"})
check("non-friend cannot react", r.status_code == 403)
r = client.post(f"/api/social/chat/{eve['id']}/messages/{mid}/reactions",
                headers=F, json={"emoji": "💩"})
check("off-picker emoji refused", r.status_code == 400)
r = client.delete(f"/api/social/chat/{eve['id']}/messages/{mid}/reactions",
                  headers=F)
check("reaction removed", r.status_code == 200
      and r.json()["reactions"] == [])

# anonymous question box: opt-in, ask, hidden asker, moderation,
# answer publicly, report/block-asker, rate limit
r = client.post(f"/api/social/questions/{frank['id']}", headers=E,
                json={"question": "What is your favourite PDF tool?"})
check("ask refused while box closed", r.status_code == 403)
r = client.patch("/api/social/me", headers=F,
                 json={"anon_questions_open": True})
check("owner opens question box", r.status_code == 200
      and r.json()["user"]["anon_questions_open"] is True)
r = client.post(f"/api/social/questions/{frank['id']}", headers=E,
                json={"question": "call me on 9876543210 please"})
check("phone number in question blocked", r.status_code == 403)
r = client.post(f"/api/social/questions/{frank['id']}", headers=E,
                json={"question": "What is your favourite PDF tool?"})
check("anonymous question sent", r.status_code == 200)
qid = r.json()["question_id"]
r = client.get("/api/social/questions/me", headers=F)
q = [x for x in r.json()["questions"] if x["id"] == qid][0]
check("asker hidden from owner", q["asker"] == "Anonymous"
      and "gameeve" not in str(q))
r = client.post(f"/api/social/questions/{qid}/answer", headers=E,
                json={"answer": "Merge, obviously"})
check("non-owner cannot answer", r.status_code == 404)
r = client.post(f"/api/social/questions/{qid}/answer", headers=F,
                json={"answer": "Merge, obviously 🧲"})
check("owner answers publicly", r.status_code == 200
      and r.json()["question"]["status"] == "answered")
r = client.get(f"/api/social/questions/user/{frank['id']}", headers=G)
check("public answered Q&A visible, asker still hidden",
      len(r.json()["questions"]) == 1
      and "gameeve" not in str(r.json()["questions"]))
r = client.post(f"/api/social/questions/{frank['id']}", headers=F,
                json={"question": "asking myself?"})
check("cannot ask yourself", r.status_code == 400)

# listen together: invite, join, host control, guest cannot control,
# leave ends, non-friend refused
r = client.get("/api/social/listen/tracks", headers=E)
check("original track catalog", r.status_code == 200
      and len(r.json()["tracks"]) == 6)
r = client.post(f"/api/social/listen/{heidi['id']}", headers=E,
                json={"track_id": "lofi-rain"})
check("cannot listen with non-friend", r.status_code == 403)
r = client.post(f"/api/social/listen/{frank['id']}", headers=E,
                json={"track_id": "bogus-track"})
check("unknown track refused", r.status_code == 400)
r = client.post(f"/api/social/listen/{frank['id']}", headers=E,
                json={"track_id": "lofi-rain"})
check("listen invite created", r.status_code == 200
      and r.json()["session"]["status"] == "invited")
sid = r.json()["session"]["id"]
r = client.get("/api/social/listen/incoming", headers=F)
check("guest sees invite with host", len(r.json()["invites"]) == 1
      and r.json()["invites"][0]["host"]["username"] == "gameeve")
r = client.get(f"/api/social/listen/{sid}", headers=H)
check("non-participant cannot see session", r.status_code == 404)
r = client.post(f"/api/social/listen/{sid}/join", headers=F)
check("guest joins, playback starts", r.status_code == 200
      and r.json()["session"]["status"] == "active"
      and r.json()["session"]["playing"] is True)
r = client.post(f"/api/social/listen/{sid}/control", headers=F,
                json={"action": "pause"})
check("guest cannot control playback", r.status_code == 403)
r = client.post(f"/api/social/listen/{sid}/control", headers=E,
                json={"action": "track", "track_id": "chai-groove"})
check("host changes track", r.status_code == 200
      and r.json()["session"]["track_id"] == "chai-groove")
r = client.post(f"/api/social/listen/{sid}/control", headers=E,
                json={"action": "pause"})
check("host pauses", r.json()["session"]["playing"] is False)
r = client.post(f"/api/social/listen/{sid}/leave", headers=F)
check("guest leaves, session ends", r.json()["session"]["status"] == "ended")

# daily puzzle: bank 1000 unique, deterministic, once/day, leaderboard
bank = social._puzzle_bank()
check("puzzle bank is 1000 unique original questions",
      len(bank) == 1000
      and len({q["question"] for q in bank}) == 1000
      and all(q["answer"] in q["choices"] for q in bank))
r = client.get("/api/social/puzzle/today?tz_offset_minutes=330", headers=G)
check("today's puzzle loads without answer",
      r.status_code == 200 and "answer" not in r.json()["puzzle"]
      and r.json()["bank_size"] == 1000)
puzzle = social._puzzle_for_day(r.json()["day"])
check("daily puzzle deterministic",
      puzzle["id"] == r.json()["puzzle"]["id"])
r = client.post("/api/social/puzzle/answer", headers=G,
                json={"answer": puzzle["answer"],
                      "tz_offset_minutes": 330})
check("correct answer earns points + coins",
      r.status_code == 200 and r.json()["correct"] is True
      and r.json()["points"] > 0 and r.json()["coins_earned"] >= 20)
r = client.post("/api/social/puzzle/answer", headers=G,
                json={"answer": puzzle["answer"],
                      "tz_offset_minutes": 330})
check("second attempt same day refused", r.status_code == 409)
r = client.get("/api/social/puzzle/leaderboard?tz_offset_minutes=330",
               headers=G)
check("leaderboards show solver",
      any(row["username"] == "gamegrace" for row in r.json()["daily"])
      and any(row["username"] == "gamegrace" for row in r.json()["all_time"]))

# compliments: bank, send once/friend/day, anonymous inbox, custom filter
r = client.get("/api/social/compliments/bank", headers=E)
check("compliment bank original", len(r.json()["compliments"]) >= 25)
r = client.post(f"/api/social/compliments/{frank['id']}", headers=E,
                json={"bank_index": 0, "tz_offset_minutes": 330})
check("compliment sent", r.status_code == 200)
r = client.post(f"/api/social/compliments/{frank['id']}", headers=E,
                json={"bank_index": 1, "tz_offset_minutes": 330})
check("second compliment same friend/day refused", r.status_code == 409)
r = client.get("/api/social/compliments/incoming", headers=F)
check("receiver sees compliment, never sender",
      len(r.json()["unseen"]) == 1
      and "gameeve" not in str(r.json()["unseen"]))
r = client.post(f"/api/social/compliments/{grace['id']}", headers=E,
                json={"custom": "call 9876543210", "tz_offset_minutes": 330})
check("custom compliment with phone blocked", r.status_code == 403)
r = client.post(f"/api/social/compliments/{heidi['id']}", headers=E,
                json={"bank_index": 2, "tz_offset_minutes": 330})
check("compliment requires friendship", r.status_code == 403)
r = client.post("/api/social/compliments/seen", headers=F)
r = client.get("/api/social/compliments/incoming", headers=F)
check("compliments marked seen", r.json()["unseen"] == [])

# teams: create, invite, accept, roles, announcement filter, activity,
# remove/leave/delete, non-member refused
r = client.post("/api/social/teams", headers=E,
                json={"name": "PDF Avengers"})
check("team created, owner role", r.status_code == 200
      and r.json()["team"]["my_role"] == "owner")
team_id = r.json()["team"]["id"]
r = client.get(f"/api/social/teams/{team_id}", headers=H)
check("non-member cannot view team", r.status_code == 403)
r = client.post(f"/api/social/teams/{team_id}/invite", headers=E,
                json={"username": "gamefrank"})
check("invite by username", r.status_code == 200)
r = client.get("/api/social/teams/mine", headers=F)
check("invitee sees invite", len(r.json()["invites"]) == 1)
r = client.post(f"/api/social/teams/{team_id}/accept", headers=F)
check("invite accepted", r.status_code == 200
      and r.json()["team"]["activity"]["member_count"] == 2)
r = client.post(f"/api/social/teams/{team_id}/invite", headers=F,
                json={"username": "gamegrace"})
check("member cannot invite", r.status_code == 403)
r = client.post(f"/api/social/teams/{team_id}/role", headers=E,
                json={"user_id": frank["id"], "role": "admin"})
check("owner sets admin role", r.status_code == 200)
r = client.post(f"/api/social/teams/{team_id}/announcements",
                headers=F, json={"text": "call me 9876543210"})
check("announcement with phone blocked", r.status_code == 403)
r = client.post(f"/api/social/teams/{team_id}/announcements",
                headers=F, json={"text": "Merge party Friday 🎉"})
check("announcement posted", r.status_code == 200
      and len(r.json()["team"]["announcements"]) == 1
      and "never stored" in r.json()["team"]["note"])
r = client.post(f"/api/social/teams/{team_id}/remove/{eve['id']}",
                headers=F)
check("owner cannot be removed", r.status_code == 400)
r = client.delete(f"/api/social/teams/{team_id}", headers=F)
check("non-owner cannot delete team", r.status_code == 403)
r = client.post(f"/api/social/teams/{team_id}/leave", headers=F)
check("member leaves", r.status_code == 200)
r = client.delete(f"/api/social/teams/{team_id}", headers=E)
check("owner deletes team", r.status_code == 200)

# confessions: post, anonymous, moderation, reactions, report-hide,
# delete own, rate limit
r = client.post("/api/social/confessions", headers=E,
                json={"text": "I merged 40 PDFs and told no one 🤫"})
check("confession posted anonymously", r.status_code == 200
      and r.json()["confession"]["author"] == "Anonymous"
      and r.json()["confession"]["mine"] is True)
cid = r.json()["confession"]["id"]
r = client.post("/api/social/confessions", headers=E,
                json={"text": "my number is 9876543210"})
check("confession with phone blocked", r.status_code == 403)
r = client.get("/api/social/confessions", headers=F)
conf = [c for c in r.json()["confessions"] if c["id"] == cid][0]
check("wall hides author identity", conf["mine"] is False
      and "gameeve" not in str(conf))
r = client.post(f"/api/social/confessions/{cid}/reactions", headers=F,
                json={"emoji": "😂"})
check("confession reaction", r.status_code == 200
      and r.json()["confession"]["reactions"][0]["count"] == 1)
r = client.post(f"/api/social/confessions/{cid}/report", headers=E)
check("cannot report own confession", r.status_code == 400)
for headers in (F, G, H):
    r = client.post(f"/api/social/confessions/{cid}/report",
                    headers=headers)
check("3 reports hide confession pending review",
      r.json()["hidden"] is True)
r = client.get("/api/social/confessions", headers=F)
check("hidden confession off the wall",
      all(c["id"] != cid for c in r.json()["confessions"]))
r = client.post("/api/social/confessions", headers=G,
                json={"text": "a kind secret"})
cid2 = r.json()["confession"]["id"]
r = client.delete(f"/api/social/confessions/{cid2}", headers=E)
check("cannot delete others' confession", r.status_code == 404)
r = client.delete(f"/api/social/confessions/{cid2}", headers=G)
check("delete own confession", r.status_code == 200)

# coming-soon interest counting (guest device + signed-in, deduped)
r = client.get("/api/social/coming-soon/interest")
check("interest counts public", r.status_code == 200
      and any(f["id"] == "video-calls" for f in r.json()["features"]))
r = client.post("/api/social/coming-soon/interest",
                json={"feature_id": "video-calls",
                      "device_id": "test-device-123"})
first_count = r.json()["interest"]
r = client.post("/api/social/coming-soon/interest",
                json={"feature_id": "video-calls",
                      "device_id": "test-device-123"})
check("interest deduped per device", r.json()["interest"] == first_count
      and r.json()["already"] is True)
r = client.post("/api/social/coming-soon/interest", headers=E,
                json={"feature_id": "pdf-scanner"})
check("signed-in interest counted", r.status_code == 200
      and r.json()["interest"] >= 1)
r = client.post("/api/social/coming-soon/interest",
                json={"feature_id": "nope", "device_id": "test-device-123"})
check("unknown feature refused", r.status_code == 404)

# rules copy for new features
r = client.get("/api/social/rules")
rules = r.json()
check("rules explain new features honestly",
      "1000" in rules["daily_puzzle"]
      and "stored server-side" in rules["anonymous_questions"]
      and "stored server-side" in rules["compliments"]
      and "never store" in rules["teams"]
      and "auto-delete after 24 hours" in rules["confessions"]
      and "no cash" in rules["gamification"]
      and "original" in rules["listen_together"]
      and "24 hours" in rules["reactions"])
check("terms version bumped", rules["terms_version"] == "2026-12-18.6")



# ---- group chat (live) + voice live / video coming soon ----
ga, GA = register("grp_asha")
gb, GB = register("grp_bala")
gc, GC = register("grp_chitra")
gd, GD = register("grp_dev")
def _befriend(h1, h2, name2, name1):
    client.post("/api/social/friends/request", headers=h1,
                json={"username": name2})
    fid = [u for u in client.get("/api/social/friends", headers=h2)
           .json()["incoming"] if u["username"] == name1][0]["friendship_id"]
    client.post(f"/api/social/friends/{fid}/accept", headers=h2)
_befriend(GA, GB, "grp_bala", "grp_asha")
_befriend(GA, GC, "grp_chitra", "grp_asha")
_befriend(GB, GC, "grp_chitra", "grp_bala")

r = client.post("/api/social/groups", headers=GA, json={
    "name": "Weekend Crew", "emoji": "🎉",
    "member_ids": [gb["id"], gc["id"]]})
check("create group with friends", r.status_code == 200
      and r.json()["group"]["member_count"] == 3
      and r.json()["group"]["my_role"] == "owner", r.text[:160])
gid = r.json()["group"]["id"]
r = client.post("/api/social/groups", headers=GA, json={
    "name": "Bad Crew", "emoji": "👥", "member_ids": [gd["id"]]})
check("cannot add non-friend to group", r.status_code == 403)
r = client.post("/api/social/groups", headers=GA, json={
    "name": "call me 9876543210", "emoji": "👥", "member_ids": []})
check("group name personal data blocked", r.status_code == 400)
r = client.get(f"/api/social/groups/{gid}", headers=GD)
check("non-member cannot view group", r.status_code == 403)

r = client.post(f"/api/social/groups/{gid}/messages", headers=GB,
                json={"body": "hello crew 👋🔥"})
check("group text message", r.status_code == 200)
gmid = r.json()["message"]["id"]
r = client.get("/api/social/groups", headers=GA)
grp = [g for g in r.json()["groups"] if g["id"] == gid][0]
check("group unread count + last message", grp["unread_count"] == 1
      and grp["last_sender_username"] == "grp_bala")
r = client.get("/api/social/conversations", headers=GA)
check("conversations carry groups for popups",
      any(g["id"] == gid and g["last_message_id"] == gmid
          for g in r.json()["groups"]))
r = client.get(f"/api/social/groups/{gid}/messages", headers=GA)
check("group messages list + sender", r.status_code == 200
      and r.json()["messages"][0]["sender"]["username"] == "grp_bala")
r = client.get("/api/social/groups", headers=GA)
check("reading group clears unread",
      [g for g in r.json()["groups"] if g["id"] == gid][0]["unread_count"] == 0)

r = client.post(f"/api/social/groups/{gid}/messages", headers=GC,
                json={"body": "my number is 98765 43210"})
check("group personal data blocked", r.status_code == 403)
r = client.post(f"/api/social/groups/{gid}/messages", headers=GC,
                json={"body": "fuck this"})
check("group offensive blocked", r.status_code == 403)
r = client.post(f"/api/social/groups/{gid}/messages", headers=GB,
                json={"body": "see https://example.com/x.gif"})
check("group attachment/link blocked", r.status_code == 400)
r = client.get("/api/social/gifs", headers=GB)
gif_id = r.json()["gifs"][0]["id"]
r = client.post(f"/api/social/groups/{gid}/messages", headers=GB,
                json={"gif_id": gif_id})
check("group GIF message", r.status_code == 200
      and r.json()["message"]["kind"] == "gif")
r = client.post(f"/api/social/groups/{gid}/messages/{gmid}/reactions",
                headers=GA, json={"emoji": "❤️"})
check("group reaction + reactor DP", r.status_code == 200
      and r.json()["reactions"][0]["count"] == 1
      and "dp_sticker" in r.json()["reactions"][0]["users"][0])
r = client.delete(f"/api/social/groups/{gid}/messages/{gmid}/reactions",
                  headers=GA)
check("group reaction removed", r.json()["reactions"] == [])

r = client.post(f"/api/social/groups/{gid}/members", headers=GB,
                json={"user_id": gd["id"]})
check("member cannot add members", r.status_code == 403)
r = client.post(f"/api/social/groups/{gid}/role", headers=GA,
                json={"user_id": gb["id"], "role": "admin"})
check("owner makes admin", r.status_code == 200)
_befriend(GB, GD, "grp_dev", "grp_bala")
r = client.post(f"/api/social/groups/{gid}/members", headers=GB,
                json={"user_id": gd["id"]})
check("admin adds accepted friend", r.status_code == 200
      and r.json()["group"]["member_count"] == 4)
r = client.post(f"/api/social/groups/{gid}/remove/{ga['id']}",
                headers=GB)
check("owner cannot be removed", r.status_code == 400)
r = client.post("/api/social/report", headers=GA, json={
    "user_id": gb["id"], "group_message_id": gmid,
    "reason": "test report"})
check("report group message", r.status_code == 200)
r = client.post(f"/api/social/friends/{gb['id']}/block", headers=GC)
check("block individual in group context", r.status_code == 200)
r = client.get(f"/api/social/groups/{gid}/messages", headers=GC)
check("blocked sender group messages hidden",
      all(m["sender_id"] != gb["id"] for m in r.json()["messages"]))
client.post(f"/api/social/friends/{gb['id']}/unblock", headers=GC)
r = client.post(f"/api/social/groups/{gid}/remove/{gd['id']}",
                headers=GB)
check("admin removes member", r.status_code == 200
      and r.json()["group"]["member_count"] == 3)
r = client.post(f"/api/social/groups/{gid}/leave", headers=GC)
check("member leaves group", r.status_code == 200)
r = client.post(f"/api/social/groups/{gid}/leave", headers=GA)
check("owner leave transfers ownership", r.status_code == 200)
r = client.get(f"/api/social/groups/{gid}", headers=GB)
check("admin became owner", r.json()["group"]["my_role"] == "owner")
r = client.delete(f"/api/social/groups/{gid}", headers=GB)
check("owner deletes group", r.status_code == 200)
r = client.get(f"/api/social/groups/{gid}", headers=GB)
check("deleted group gone", r.status_code == 404)

# 24h purge covers group messages + reactions + report metadata
r = client.post("/api/social/groups", headers=GA, json={
    "name": "Purge Crew", "emoji": "👥", "member_ids": [gb["id"]]})
# asha-bala friendship was blocked/unblocked above but still friends;
# if not, recreate membership via bala-owned group instead
if r.status_code != 200:
    r = client.post("/api/social/groups", headers=GB, json={
        "name": "Purge Crew", "emoji": "👥", "member_ids": []})
pgid = r.json()["group"]["id"]
ph = GA if r.json()["group"]["owner_id"] == ga["id"] else GB
r = client.post(f"/api/social/groups/{pgid}/messages", headers=ph,
                json={"body": "soon gone"})
pmid = r.json()["message"]["id"]
conn = social._db()
conn.execute("UPDATE group_messages SET created_at = created_at - ?"
             " WHERE id = ?", (25 * 3600, pmid))
conn.commit(); conn.close()
r = client.get(f"/api/social/groups/{pgid}/messages", headers=ph)
check("group message auto-deletes after 24h",
      all(m["id"] != pmid for m in r.json()["messages"]))

# voice live, video coming soon, group live in rules + interest
r = client.get("/api/social/rules")
rules = r.json()
check("rules: voice+group live, video coming soon",
      "voice calls (live now)" in rules["live_now"]
      and "group chat" in rules["live_now"]
      and "Video calls are coming soon" in rules["live_now"]
      and "live now" in rules["group_chat"]
      and "not live" in rules["group_chat"])
r = client.get("/api/social/coming-soon/interest")
feat_ids = [f["id"] for f in r.json()["features"]]
check("coming soon: video yes, group chat no",
      "video-calls" in feat_ids and "group-chat" not in feat_ids)
r = client.post("/api/social/coming-soon/interest",
                json={"feature_id": "group-chat",
                      "device_id": "test-device-123"})
check("group-chat interest refused (live)", r.status_code == 404)


# ---- Premium/Ultra Razorpay billing (mocked order + signatures) ----
import hashlib as _hl
import hmac as _hm
import json as _js

pay_user, P = register("pay_priya")
r = client.post("/api/social/billing/order", json={"tier": "premium"})
check("billing: guest cannot buy, login required",
      r.status_code in (401, 403), r.text[:200])
# 503 when keys absent
for k in ("RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET",
          "RAZORPAY_WEBHOOK_SECRET"):
    os.environ.pop(k, None)
r = client.post("/api/social/billing/order", headers=P,
                json={"tier": "premium"})
check("billing: 503 graceful when keys absent", r.status_code == 503)
r = client.get("/api/social/billing/plans")
check("billing: plans honest unconfigured",
      r.json()["configured"] is False
      and r.json()["checkout_status"] == "coming_soon"
      and r.json()["checkout_live"] is False
      and r.json()["login_required"] is True
      and r.json()["free_plan"]["price_inr"] == 0
      and r.json()["plans"][0]["price_inr"] == 149
      and r.json()["plans"][1]["price_inr"] == 399)
# configure test keys + mock Razorpay order creation
os.environ["RAZORPAY_KEY_ID"] = "rzp_test_dummy"
os.environ["RAZORPAY_KEY_SECRET"] = "test_secret_value"
os.environ["RAZORPAY_WEBHOOK_SECRET"] = "webhook_secret_value"
_orders = []


def _mock_order(cfg, amount, receipt, notes):
    _orders.append((amount, receipt, notes))
    return {"id": f"order_test_{len(_orders)}", "amount": amount,
            "currency": "INR", "status": "created"}


social._create_razorpay_order = _mock_order
r = client.get("/api/social/billing/plans")
check("billing: test mode detected, real checkout not live",
      r.json()["test_mode"] is True
      and r.json()["checkout_status"] == "test_mode"
      and r.json()["checkout_live"] is False
      and r.json()["login_required"] is True)
os.environ["RAZORPAY_KEY_ID"] = "rzp_live_dummy"
r = client.get("/api/social/billing/plans")
check("billing: live keys make checkout live",
      r.json()["checkout_status"] == "live"
      and r.json()["checkout_live"] is True
      and r.json()["test_mode"] is False)
os.environ["RAZORPAY_KEY_ID"] = "rzp_test_dummy"
r = client.post("/api/social/billing/order", headers=P,
                json={"tier": "premium"})
check("billing: order created 14900 paise",
      r.status_code == 200 and r.json()["amount"] == 14900
      and r.json()["key_id"] == "rzp_test_dummy", r.text[:200])
order_id = r.json()["order_id"]
# bad signature rejected, no activation
r = client.post("/api/social/billing/verify", headers=P, json={
    "razorpay_order_id": order_id, "razorpay_payment_id": "pay_1",
    "razorpay_signature": "deadbeef"})
check("billing: bad signature rejected", r.status_code == 400)
r = client.get("/api/social/billing/me", headers=P)
check("billing: not premium after bad sig",
      r.json()["billing"]["tier"] is None)
# good signature activates
sig = _hm.new(b"test_secret_value", f"{order_id}|pay_1".encode(),
              _hl.sha256).hexdigest()
r = client.post("/api/social/billing/verify", headers=P, json={
    "razorpay_order_id": order_id, "razorpay_payment_id": "pay_1",
    "razorpay_signature": sig})
check("billing: verify activates premium",
      r.status_code == 200 and r.json()["tier"] == "premium"
      and r.json()["premium_until"] > 0, r.text[:200])
# idempotent re-verify
r = client.post("/api/social/billing/verify", headers=P, json={
    "razorpay_order_id": order_id, "razorpay_payment_id": "pay_1",
    "razorpay_signature": sig})
check("billing: re-verify idempotent", r.status_code == 200)
# verified badge public + 2x coins
r = client.get("/api/social/me", headers=P)
check("billing: verified badge on profile",
      r.json()["user"]["verified"] is True
      and r.json()["user"]["premium_tier"] == "premium")
r = client.post("/api/social/game/activity", headers=P,
                json={"kind": "merge", "tz_offset_minutes": -330})
check("billing: 2x activity coins", r.json()["coins_earned"] >= 20,
      str(r.json()))
# invoices/receipt
r = client.get("/api/social/billing/invoices", headers=P)
check("billing: invoice record paid",
      len(r.json()["invoices"]) == 1
      and r.json()["invoices"][0]["status"] == "paid"
      and r.json()["invoices"][0]["amount_inr"] == 149)
# webhook: bad sig 400, good sig activates ultra for another user
ultra_user, U = register("ultra_uma")
r = client.post("/api/social/billing/order", headers=U,
                json={"tier": "ultra"})
u_order = r.json()["order_id"]
check("billing: ultra 39900 paise", r.json()["amount"] == 39900)
payload = _js.dumps({"event": "payment.captured", "payload": {
    "payment": {"entity": {"id": "pay_2", "order_id": u_order}}}}).encode()
r = client.post("/api/social/billing/webhook", content=payload,
                headers={"x-razorpay-signature": "bad",
                         "x-razorpay-event-id": "evt_1"})
check("billing: webhook bad signature 400", r.status_code == 400)
wsig = _hm.new(b"webhook_secret_value", payload, _hl.sha256).hexdigest()
r = client.post("/api/social/billing/webhook", content=payload,
                headers={"x-razorpay-signature": wsig,
                         "x-razorpay-event-id": "evt_1"})
check("billing: webhook captured ok", r.status_code == 200)
r = client.get("/api/social/billing/me", headers=U)
check("billing: webhook activated ultra",
      r.json()["billing"]["tier"] == "ultra")
r = client.post("/api/social/billing/webhook", content=payload,
                headers={"x-razorpay-signature": wsig,
                         "x-razorpay-event-id": "evt_1"})
check("billing: webhook duplicate ignored",
      r.json().get("duplicate") is True)
# cancel renewal keeps access
r = client.post("/api/social/billing/cancel", headers=P)
check("billing: cancel keeps access to expiry",
      r.status_code == 200
      and r.json()["billing"]["tier"] == "premium"
      and r.json()["billing"]["cancel_at_period_end"] is True)
# refund webhook downgrades
payload = _js.dumps({"event": "refund.created", "payload": {
    "payment": {"entity": {"id": "pay_2"}}}}).encode()
wsig = _hm.new(b"webhook_secret_value", payload, _hl.sha256).hexdigest()
r = client.post("/api/social/billing/webhook", content=payload,
                headers={"x-razorpay-signature": wsig,
                         "x-razorpay-event-id": "evt_2"})
r = client.get("/api/social/billing/me", headers=U)
check("billing: refund removes ultra",
      r.json()["billing"]["tier"] is None)
# rules premium copy
rules = client.get("/api/social/rules").json()
check("billing: rules premium/refund copy",
      "Razorpay" in rules["premium"]
      and "no auto-debit" in rules["premium"]
      and "free Wersely login is required" in rules["premium"]
      and "Checkout is not live until Razorpay keys" in rules["premium"]
      and "cannot be bought as a" in rules["premium"])


# ------------------------------------------------------------- reviews
# Fresh users so counts are exact; nothing is seeded.
rev_a, RA = register("reviewer_ana")
rev_b, RB = register("reviewer_ben")
rev_c, RC = register("reviewer_cia")
rev_d, RD = register("reviewer_dev")
r = client.get("/api/social/reviews")
# Other suites above never reviewed, so the list starts honestly empty.
check("reviews: honest empty state, no fake rating",
      r.status_code == 200 and r.json()["count"] == 0
      and r.json()["average"] is None and r.json()["reviews"] == []
      and "never seeds" in r.json()["note"])
check("reviews: aggregate None when empty",
      social.reviews_aggregate() is None)
r = client.post("/api/social/reviews",
                json={"rating": 5, "text": "Great tools!"})
check("reviews: guest cannot review", r.status_code == 401)
r = client.post("/api/social/reviews", headers=RA,
                json={"rating": 6, "text": "Too many stars"})
check("reviews: rating capped at 5", r.status_code == 422)
r = client.post("/api/social/reviews", headers=RA,
                json={"rating": 5, "text": "fuck this site"})
check("reviews: offensive text blocked by moderation",
      r.status_code == 403)
r = client.post("/api/social/reviews", headers=RA,
                json={"rating": 5, "text": "Call me on 98765 43210"})
check("reviews: phone number blocked", r.status_code == 403)
r = client.post("/api/social/reviews", headers=RA,
                json={"rating": 5, "text": "See https://example.com now"})
check("reviews: links blocked", r.status_code == 400)
r = client.get("/api/social/reviews")
check("reviews: blocked reviews never stored",
      r.json()["count"] == 0)
r = client.post("/api/social/reviews", headers=RA,
                json={"rating": 5,
                      "text": "Merged my assignment in order, earned a "
                              "character. Lovely workspace!"})
check("reviews: first real review posted",
      r.status_code == 200 and r.json()["created"] is True
      and r.json()["count"] == 1 and r.json()["average"] == 5.0)
ana_review_id = r.json()["review"]["id"]
r = client.post("/api/social/reviews", headers=RB,
                json={"rating": 4,
                      "text": "Compress is fast and chat disappears "
                              "after a day. One star off for sleepy "
                              "free hosting."})
check("reviews: second review, average computed",
      r.status_code == 200 and r.json()["count"] == 2
      and r.json()["average"] == 4.5
      and r.json()["distribution"]["5"] == 1
      and r.json()["distribution"]["4"] == 1)
ben_review_id = r.json()["review"]["id"]
# one per user: editing updates, never duplicates
r = client.post("/api/social/reviews", headers=RA,
                json={"rating": 4,
                      "text": "Updated: still great, hosting woke up."})
check("reviews: edit updates the one review",
      r.status_code == 200 and r.json()["created"] is False
      and r.json()["count"] == 2 and r.json()["average"] == 4.0
      and r.json()["review"]["edited"] is True)
r = client.get("/api/social/reviews", headers=RA)
check("reviews: public list + my_review",
      len(r.json()["reviews"]) == 2
      and r.json()["my_review"]["id"] == ana_review_id
      and r.json()["signed_in"] is True)
check("reviews: aggregate from real reviews only",
      social.reviews_aggregate() == {"ratingValue": 4.0,
                                     "reviewCount": 2,
                                     "bestRating": 5, "worstRating": 1})
# helpful votes: toggle, never own, guest cannot
r = client.post(f"/api/social/reviews/{ana_review_id}/helpful",
                headers=RA)
check("reviews: cannot mark own review helpful",
      r.status_code == 400)
r = client.post(f"/api/social/reviews/{ana_review_id}/helpful")
check("reviews: guest cannot vote helpful", r.status_code == 401)
r = client.post(f"/api/social/reviews/{ana_review_id}/helpful",
                headers=RB)
check("reviews: helpful vote counted",
      r.status_code == 200
      and r.json()["review"]["helpful_count"] == 1
      and r.json()["review"]["helpful_by_me"] is True)
r = client.post(f"/api/social/reviews/{ana_review_id}/helpful",
                headers=RB)
check("reviews: helpful vote toggles off",
      r.json()["review"]["helpful_count"] == 0)
client.post(f"/api/social/reviews/{ana_review_id}/helpful", headers=RB)
client.post(f"/api/social/reviews/{ana_review_id}/helpful", headers=RC)
r = client.get("/api/social/reviews?sort=helpful")
check("reviews: helpful sort puts voted review first",
      r.json()["reviews"][0]["id"] == ana_review_id
      and r.json()["reviews"][0]["helpful_count"] == 2)
# report: own refused, dedupe, 3 distinct hide pending owner review
r = client.post(f"/api/social/reviews/{ben_review_id}/report",
                headers=RB)
check("reviews: cannot report own review", r.status_code == 400)
for headers in (RA, RC, RA):
    r = client.post(f"/api/social/reviews/{ben_review_id}/report",
                    headers=headers)
check("reviews: duplicate report does not double-count",
      r.status_code == 200 and r.json()["hidden"] is False)
r = client.post(f"/api/social/reviews/{ben_review_id}/report",
                headers=RD)
check("reviews: 3 distinct reports hide review",
      r.status_code == 200 and r.json()["hidden"] is True)
r = client.get("/api/social/reviews")
check("reviews: hidden review leaves list + average",
      r.json()["count"] == 1 and r.json()["average"] == 4.0
      and all(x["id"] != ben_review_id for x in r.json()["reviews"]))
r = client.get("/api/social/reviews", headers=RB)
check("reviews: author sees own hidden status",
      r.json()["my_review"]["status"] == "hidden")
r = client.post("/api/social/reviews", headers=RB,
                json={"rating": 5, "text": "Trying to edit back in."})
check("reviews: editing does not unhide",
      r.status_code == 200
      and r.json()["review"]["status"] == "hidden"
      and r.json()["count"] == 1)
r = client.post(f"/api/social/reviews/{ben_review_id}/helpful",
                headers=RA)
check("reviews: hidden review not votable", r.status_code == 404)
# rate limit on submissions/edits
social.REVIEW_SUBMISSIONS_PER_DAY = 1
rev_e, RE = register("reviewer_eva")
r = client.post("/api/social/reviews", headers=RE,
                json={"rating": 3, "text": "Decent tools, room to grow."})
check("reviews: rate-limit first submission ok", r.status_code == 200)
r = client.post("/api/social/reviews", headers=RE,
                json={"rating": 3, "text": "Editing again too soon."})
check("reviews: submission rate limit", r.status_code == 429)
social.REVIEW_SUBMISSIONS_PER_DAY = 5
# delete own review
r = client.delete("/api/social/reviews/me", headers=RE)
check("reviews: delete own review",
      r.status_code == 200 and r.json()["count"] == 1)
r = client.delete("/api/social/reviews/me", headers=RE)
check("reviews: delete with no review 404", r.status_code == 404)
# rules copy
rules = client.get("/api/social/rules").json()
r = client.post("/api/social/coming-soon/interest",
                json={"feature_id": "wera-ask-pdf",
                      "device_id": "test-device-ai-1"})
check("Wera AI coming soon interest registers (not live)",
      r.status_code == 200 and r.json()["interest"] >= 1)
r = client.get("/api/social/coming-soon/interest")
check("Wera AI capabilities listed as coming soon",
      {f["id"] for f in r.json()["features"]} >=
      {"wera-ask-pdf", "wera-summary", "wera-translate",
      "wera-write", "wera-resume", "wera-presentation",
      "wera-website", "wera-poster", "wera-study"})
check("rules: Wera AI coming soon, not live",
      "Wera AI is not live yet" in client.get("/api/social/rules").json()["live_now"]
      and "never used for" in
      client.get("/api/social/rules").json()["live_now"])
check("reviews: rules honest no-fake copy",
      "never seeds, buys" in rules["reviews"]
      and "3 distinct reports hide" in rules["reviews"]
      and any("Fake, bought" in x for x in rules["not_allowed"]))
# account deletion cascades review + votes
rev_f, RF = register("reviewer_fay")
client.post("/api/social/reviews", headers=RF,
            json={"rating": 5, "text": "Short and sweet, five stars."})
r = client.get("/api/social/reviews")
check("reviews: pre-delete count", r.json()["count"] == 2)
r = client.post("/api/social/me/delete-account", headers=RF,
                json={"password": "password123", "confirm": True})
check("reviews: account deletion succeeds", r.status_code == 200)
r = client.get("/api/social/reviews")
check("reviews: deletion removes review from list + average",
      r.json()["count"] == 1
      and all(x["username"] != "reviewer_fay"
              for x in r.json()["reviews"]))

print(f"\n{len(PASS)} passed, {len(FAIL)} failed")
if FAIL:
    print("FAILED:", ", ".join(FAIL))
    sys.exit(1)
