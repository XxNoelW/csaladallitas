#!/usr/bin/env python3
"""E2E checks against the live GitHub Pages site + live Worker API."""
import json, os, random, subprocess, sys, time, urllib.request, urllib.error
from playwright.sync_api import sync_playwright, expect

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
SITE = "https://xxnoelw.github.io/csaladallitas/"
API = "https://csaladallitas-api.knoel99-morcik.workers.dev"
YEAR = 2026
passed = []

def ok(name):
    passed.append(name)
    print("PASS", name, flush=True)

def call(method, path, body=None, token=None, origin="https://xxnoelw.github.io"):
    req = urllib.request.Request(
        API + path,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
    )
    if body is not None:
        req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    if origin:
        req.add_header("Origin", origin)
    # Cloudflare blocks the default Python-urllib user-agent (error 1010).
    req.add_header("User-Agent", "CsaladallitasLiveE2E/1.0 (Mozilla/5.0)")
    try:
        r = urllib.request.urlopen(req, timeout=30)
        return r.status, json.loads(r.read() or b"{}"), dict(r.headers)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            j = json.loads(raw)
        except Exception:
            j = {"_raw": raw[:200].decode("utf-8", "replace")}
        return e.code, j, dict(e.headers)

def register_ui(page, user, email, pw):
    page.goto(SITE + f"?z={random.randint(1,10**9)}", wait_until="networkidle", timeout=45000)
    page.wait_for_selector("#calGrid .day-cell")
    # API is live: offline banner must stay hidden
    expect(page.locator("#offlineBanner")).to_be_hidden()
    page.click("#btnCreate")
    page.fill("#rUser", user)
    page.fill("#rEmail", email)
    page.fill("#rPass", pw)
    page.fill("#rPass2", pw)
    page.click("#regForm button[type=submit]")
    expect(page.locator("#authArea .who")).to_contain_text(user, timeout=15000)

def pick_day(page, d, month_name="december"):
    page.click(f'button.day-cell[aria-label^="{YEAR}. {month_name} {d}."]')

suffix = str(random.randint(10000, 99999))
USER = "e2e_anna_" + suffix
ADMIN = "e2e_admin_" + suffix
# passwords stay in-process only
USER_PW = "Jelszo-Live-" + suffix
ADMIN_PW = "Admin-Live-" + suffix

# seed a couple of slots after promoting admin (via API, then book in UI)
s, j, _ = call("GET", "/api/health")
assert s == 200 and j.get("ok"), (s, j)
ok("live API health")

with sync_playwright() as p:
    b = p.chromium.launch()
    errors = []

    def mk(vw=1280, vh=900):
        ctx = b.new_context(viewport={"width": vw, "height": vh}, locale="hu-HU", timezone_id="Europe/Budapest")
        pg = ctx.new_page()
        pg.on("dialog", lambda d: d.accept())
        pg.on("pageerror", lambda e: errors.append(str(e)))
        return ctx, pg

    # --- normal user registers and session persists ---
    ctxU, U = mk()
    register_ui(U, USER, f"{USER}@example.com", USER_PW)
    tokenU = U.evaluate("localStorage.getItem('csal_token')")
    assert tokenU
    ok("UI register")
    U.reload()
    U.wait_for_selector("#authArea .who")
    expect(U.locator("#authArea .who")).to_contain_text(USER)
    ok("session persists after reload")
    assert U.locator("#admin").is_hidden()
    ok("admin panel hidden for normal user")

    # --- normal user cannot create slots or group dates (server-enforced) ---
    for body, name in [
        ({"date": f"{YEAR}-12-20", "time": "09:00", "type": "single", "location": "both"}, "single slot"),
        ({"date": f"{YEAR}-12-21", "time": "09:00", "type": "group", "capacity": 5, "location": "online"}, "GROUP date"),
    ]:
        s, j, _ = call("POST", "/api/slots", body, token=tokenU)
        assert s == 403, (name, s, j)
        ok(f"normal user cannot create {name} (403)")
    s, j, _ = call("GET", "/api/admin/bookings", token=tokenU)
    assert s == 403
    ok("normal user cannot read admin bookings (403)")

    # --- admin account + promote + create slots ---
    ctxA, A = mk()
    register_ui(A, ADMIN, f"{ADMIN}@example.com", ADMIN_PW)
    assert A.locator("#admin").is_hidden()
    ok("fresh account is not admin")
    env = os.environ.copy()
    out = subprocess.run(
        [os.path.join(ROOT, "scripts/make-admin.sh"), ADMIN],
        capture_output=True, text=True, env=env,
    )
    print("make-admin stdout:", out.stdout.strip(), file=sys.stderr)
    print("make-admin stderr tail:", (out.stderr or "")[-400:], file=sys.stderr)
    assert out.returncode == 0, out.stderr
    ok("make-admin.sh promotes username on remote D1")
    A.reload()
    A.wait_for_selector("#admin:not([hidden])", timeout=15000)
    expect(A.locator("#authArea .pill")).to_have_text("admin")
    ok("admin sees admin controls after promotion")

    tokenA = A.evaluate("localStorage.getItem('csal_token')")
    # individual slot (online or at home) + a group date, later in December 2026
    s, j, _ = call("POST", "/api/slots", {
        "date": f"{YEAR}-12-20", "time": "10:00", "type": "single",
        "location": "both", "note": "Egyéni alkalom (teszt)",
    }, token=tokenA)
    assert s in (200, 201) and j.get("ok"), (s, j)
    ok("admin creates an individual slot")
    s, j, _ = call("POST", "/api/slots", {
        "date": f"{YEAR}-12-21", "time": "17:00", "type": "group",
        "capacity": 6, "location": "online", "note": "Csoportos családállítás (teszt)",
    }, token=tokenA)
    assert s in (200, 201) and j.get("ok"), (s, j)
    ok("admin creates a GROUP date")

    # --- screenshot of the public live site (logged-out, calendar with dates) ---
    ctxS, D = mk(1440, 900)
    D.goto(SITE + f"?z={random.randint(1,10**9)}", wait_until="networkidle", timeout=45000)
    D.wait_for_selector("#calGrid .day-cell")
    D.wait_for_timeout(1800)
    expect(D.locator("#offlineBanner")).to_be_hidden()
    expect(D.locator('button.day-cell.avail[aria-label^="2026. december 20."]')).to_have_count(1)
    D.evaluate("window.scrollTo(0,0)")
    hgt = D.evaluate("document.documentElement.scrollHeight")
    D.set_viewport_size({"width": 1440, "height": hgt})
    D.wait_for_timeout(1200)
    D.screenshot(path="/workspace/mom-site-live.png")
    ok("live screenshot written")

    # --- normal user books Online + Alone via UI ---
    U.reload()
    U.wait_for_selector("#calGrid .day-cell")
    # December should be visible (today is Dec 2026); navigate if needed
    if U.locator("#monthTitle").inner_text().lower().find("december") < 0:
        U.click("#monthChips button:has-text('dec')")
        U.wait_for_timeout(300)
    assert U.locator('input[name=fLoc][value=online]').is_checked()
    assert U.locator('input[name=fMode][value=alone]').is_checked()
    expect(U.locator('button.day-cell.avail[aria-label^="2026. december 20."]')).to_have_count(1)
    expect(U.locator('button.day-cell.avail[aria-label^="2026. december 21."]')).to_have_count(0)
    ok("calendar shows individual slot, hides group date in Egyedül mode")
    pick_day(U, 20)
    U.click(".slot[data-slot] button.btn-primary")
    U.fill("#bName", "Teszt Anna")
    U.fill("#bEmail", f"{USER}@example.com")
    U.fill("#bContact", f"{USER}@example.com")
    U.click("#bookBtn")
    expect(U.locator("#bookOk")).to_contain_text("Teszt Anna", timeout=15000)
    ok("user books slot: Online + Alone (live UI)")
    expect(U.locator("#mineList")).to_contain_text("Egyedül")
    ok("booking appears under Foglalásaim")

    # persist + admin can see it
    s, sl, _ = call("GET", "/api/slots", token=tokenU)
    single = [x for x in sl["slots"] if x["date"] == f"{YEAR}-12-20" and x["time"] == "10:00"][0]
    assert single["booked"] == 1 and single["mine"]
    ok("booking stored on the server")
    s, adm, _ = call("GET", "/api/admin/bookings", token=tokenA)
    assert s == 200
    names = [b.get("name") for b in adm.get("bookings") or []]
    assert "Teszt Anna" in names, names
    ok("admin sees the booking on the server")

    # --- UI login after logout ---
    U.click("#authArea .btn-small:has-text('Kilépés')")
    expect(U.locator("#btnCreate")).to_be_visible()
    U.click("#authArea .btn-small:has-text('Belépés')")
    U.fill("#lUser", USER)
    U.fill("#lPass", USER_PW)
    U.click("#loginForm button[type=submit]")
    expect(U.locator("#authArea .who")).to_contain_text(USER, timeout=15000)
    ok("UI log in")

    assert not errors, errors
    ok("no JS errors")
    b.close()

print(f"\nALL {len(passed)} LIVE CHECKS PASSED")
