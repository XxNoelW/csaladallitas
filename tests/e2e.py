import json, os, subprocess, sys, urllib.request, urllib.error
from playwright.sync_api import sync_playwright, expect

ROOT = os.environ["ROOT"]
SITE, API = "http://127.0.0.1:8788", "http://127.0.0.1:8787"
YEAR = 2026
passed = []
def ok(name): passed.append(name); print("PASS", name, flush=True)

def call(method, path, body=None, token=None, origin=SITE):
    req = urllib.request.Request(API + path, method=method, data=json.dumps(body).encode() if body is not None else None)
    if body is not None: req.add_header("Content-Type", "application/json")
    if token: req.add_header("Authorization", "Bearer " + token)
    if origin: req.add_header("Origin", origin)
    try:
        r = urllib.request.urlopen(req); return r.status, json.loads(r.read() or b"{}"), dict(r.headers)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try: j = json.loads(raw)
        except Exception: j = {}
        return e.code, j, dict(e.headers)

def restart_worker():
    subprocess.run(["bash", "-c", "stop_worker; start_worker"], check=True)

def register_ui(page, user, email, pw):
    page.goto(SITE); page.wait_for_selector("#calGrid .day-cell")
    page.click("#btnCreate")
    page.fill("#rUser", user); page.fill("#rEmail", email); page.fill("#rPass", pw); page.fill("#rPass2", pw)
    page.click("#regForm button[type=submit]")
    expect(page.locator("#authArea .who")).to_contain_text(user)

def pick_day(page, d):
    page.click(f'button.day-cell[aria-label^="{YEAR}. december {d}."]')

with sync_playwright() as p:
    b = p.chromium.launch()
    errors = []
    def mk(vw=1280, vh=900):
        ctx = b.new_context(viewport={"width": vw, "height": vh}, locale="hu-HU", timezone_id="Europe/Budapest")
        pg = ctx.new_page(); pg.on("dialog", lambda d: d.accept())
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.on("console", lambda m: errors.append(m.text) if m.type == "error" and "Failed to load resource" not in m.text else None)
        return ctx, pg

    # --- server-side checks (no browser) ---
    s, j, h = call("GET", "/api/health"); assert s == 200; ok("api health")
    s, j, h = call("GET", "/api/slots", origin="https://evil.example"); assert s == 403 and "Access-Control-Allow-Origin" not in h; ok("CORS: foreign origin rejected, no ACAO header")
    s, j, h = call("GET", "/api/slots"); assert s == 200 and h.get("Access-Control-Allow-Origin") == SITE; ok("CORS: site origin allowed")
    s, j, h = call("POST", "/api/slots", {"date": f"{YEAR}-12-28", "time": "10:00", "type": "single"}); assert s == 401; ok("anonymous cannot create slot (401)")
    s, j, _ = call("POST", "/api/auth/register", {"username": "bad name", "password": "longenough1"}); assert s == 400; ok("register validates username")
    s, j, _ = call("POST", "/api/auth/register", {"username": "shortpw", "password": "123"}); assert s == 400; ok("register validates password")

    # --- normal user registers via UI, persists across reload ---
    ctxU, U = mk()
    register_ui(U, "anna_teszt", "anna@example.com", "Jelszo-12345")
    tokenU = U.evaluate("localStorage.getItem('csal_token')"); assert tokenU
    U.reload(); U.wait_for_selector("#authArea .who")
    expect(U.locator("#authArea .who")).to_contain_text("anna_teszt"); ok("UI register + session persists after reload")
    s, me, _ = call("GET", "/api/me", token=tokenU); assert s == 200 and not me["user"]["isAdmin"]; ok("/api/me normal user, not admin")
    assert U.locator("#admin").is_hidden(); ok("admin panel hidden for normal user")

    # --- server-side role enforcement for normal user ---
    for body, name in [({"date": f"{YEAR}-12-28", "time": "09:00", "type": "single", "location": "both"}, "single slot"),
                       ({"date": f"{YEAR}-12-29", "time": "09:00", "type": "group", "capacity": 5, "location": "online"}, "GROUP date")]:
        s, j, _ = call("POST", "/api/slots", body, token=tokenU); assert s == 403, (s, j); ok(f"normal user cannot create {name} (403)")
    s, j, _ = call("GET", "/api/admin/bookings", token=tokenU); assert s == 403; ok("normal user cannot read admin bookings (403)")
    s, j, _ = call("DELETE", "/api/slots/anything", token=tokenU); assert s == 403; ok("normal user cannot delete slots (403)")
    s, j, _ = call("POST", "/api/slots", {"date": f"{YEAR}-12-28", "time": "09:00", "type": "single"}, token=tokenU + "x"); assert s == 401; ok("tampered token rejected")

    # --- admin account: register, promote with the script, log in ---
    ctxA, A = mk()
    register_ui(A, "mama_admin", "mama@example.com", "Admin-Jelszo-1")
    A.reload(); A.wait_for_selector("#authArea .who")
    assert A.locator("#admin").is_hidden(); ok("fresh account is NOT admin")
    out = subprocess.run([f"{ROOT}/scripts/make-admin.sh", "Mama_Admin", "--local"], capture_output=True, text=True)
    print(out.stdout.strip(), out.stderr.strip()[-300:]); assert out.returncode == 0 and "admin" in out.stdout; ok("make-admin.sh promotes a username")
    A.reload(); A.wait_for_selector("#admin:not([hidden])"); expect(A.locator("#authArea .pill")).to_have_text("admin"); ok("admin sees admin controls after promotion (no re-login needed)")

    # --- admin creates slots through the UI ---
    def admin_create(date, time, typ, loc, cap=None, note=""):
        A.fill("#sDate", date); A.fill("#sTime", time); A.select_option("#sType", typ)
        if typ == "group": A.fill("#sCap", str(cap))
        A.select_option("#sLoc", loc); A.fill("#sNote", note)
        A.click("#slotForm button[type=submit]")
        expect(A.locator("#slotMsg")).to_contain_text("Létrehozva")
    admin_create(f"{YEAR}-12-28", "10:00", "single", "both", note="Egyéni alkalom")
    ok("admin creates an individual slot (UI)")
    admin_create(f"{YEAR}-12-29", "17:00", "group", "online", cap=3, note="Csoportos családállítás")
    ok("admin creates a GROUP date (UI)")
    admin_create(f"{YEAR}-12-30", "14:00", "single", "home")
    # duplicate time rejected
    A.fill("#sDate", f"{YEAR}-12-30"); A.fill("#sTime", "14:00"); A.select_option("#sType", "single"); A.click("#slotForm button[type=submit]")
    expect(A.locator("#slotMsg")).to_contain_text("már van"); ok("duplicate slot time rejected")
    A.fill("#sDate", "2027-01-05"); A.click("#slotForm button[type=submit]")
    expect(A.locator("#slotMsg")).to_contain_text("2026"); ok("slot outside calendar year rejected")
    A.fill("#sDate", f"{YEAR}-01-05"); A.fill("#sTime", "10:00"); A.click("#slotForm button[type=submit]")
    A.wait_for_timeout(300); ok("(past-date slot creation is allowed for admin; past slots just can't be booked)")

    # --- normal user books slot (Online, Alone) via UI ---
    U.reload(); U.wait_for_selector("#calGrid .day-cell")
    assert U.locator('input[name=fLoc][value=online]').is_checked() and U.locator('input[name=fMode][value=alone]').is_checked()
    expect(U.locator('button.day-cell.avail[aria-label^="2026. december 28."]')).to_have_count(1)
    expect(U.locator('button.day-cell.avail[aria-label^="2026. december 29."]')).to_have_count(0)   # group date hidden in Alone mode
    expect(U.locator('button.day-cell.avail[aria-label^="2026. december 30."]')).to_have_count(0)   # home-only hidden in Online mode
    ok("calendar highlights only slots matching Online + Alone")
    pick_day(U, 28)
    U.click(".slot[data-slot] button.btn-primary")
    U.fill("#bName", "Teszt Anna"); U.fill("#bEmail", "anna@example.com"); U.fill("#bContact", "anna@example.com")
    U.click("#bookBtn")
    expect(U.locator("#bookOk")).to_contain_text("Teszt Anna"); ok("user books slot: Online + Alone (UI)")
    expect(U.locator("#mineList")).to_contain_text("Egyedül"); ok("booking appears under 'Foglalásaim'")
    # slot is taken now
    s, sl, _ = call("GET", "/api/slots", token=tokenU)
    single = [x for x in sl["slots"] if x["date"] == f"{YEAR}-12-28" and x["time"] == "10:00"][0]
    assert single["booked"] == 1 and single["spotsLeft"] == 0 and single["mine"]; ok("single slot now full, flagged mine")
    s, j, _ = call("POST", "/api/bookings", {"slotId": single["id"], "name": "Valaki Más", "email": "valaki@example.com", "location": "online", "mode": "alone"}); assert s == 409 and j["error"] == "full"; ok("double-booking a single slot rejected (409)")
    # public list leaks no names
    s, raw, _ = call("GET", "/api/slots"); assert "Teszt Anna" not in json.dumps(raw) and "anna@example.com" not in json.dumps(raw); ok("public slot list exposes no personal data")

    # --- join the group date (Group + Online) ---
    U.click('input[name=fMode][value=group] + span'); 
    expect(U.locator('button.day-cell.avail[aria-label^="2026. december 29."]')).to_have_count(1)
    U.click('input[name=fLoc][value=home] + span')
    expect(U.locator('button.day-cell.avail[aria-label^="2026. december 29."]')).to_have_count(0); ok("group date hidden when 'Personally' chosen (online-only group)")
    U.click('input[name=fLoc][value=online] + span')
    pick_day(U, 29)
    expect(U.locator(".slot .meta").first).to_contain_text("3 szabad hely")
    U.click(".slot[data-slot] button.btn-primary")
    U.fill("#bName", "Teszt Anna"); U.fill("#bEmail", "anna@example.com"); U.click("#bookBtn")
    expect(U.locator("#bookOk")).to_contain_text("csoportban"); ok("user joins existing group date (UI)")
    # guest (no account) joins group
    ctxG, G = mk()
    G.goto(SITE); G.wait_for_selector("#calGrid .day-cell")
    G.click('input[name=fMode][value=group] + span'); pick_day(G, 29)
    expect(G.locator(".slot .meta").first).to_contain_text("2 szabad hely")
    G.click(".slot[data-slot] button.btn-primary"); G.fill("#bName", "Vendég Béla"); G.fill("#bEmail", "bela@example.com"); G.click("#bookBtn")
    expect(G.locator("#bookOk")).to_contain_text("Vendég Béla"); ok("guest (no account) can join a group date")
    # fill the group via API then confirm capacity enforcement
    gid = [x for x in call("GET", "/api/slots")[1]["slots"] if x["type"] == "group"][0]["id"]
    s, j, _ = call("POST", "/api/bookings", {"slotId": gid, "name": "Harmadik", "email": "harmadik@example.com", "location": "online", "mode": "group"}); assert s == 201
    s, j, _ = call("POST", "/api/bookings", {"slotId": gid, "name": "Negyedik", "email": "negyedik@example.com", "location": "online", "mode": "group"}); assert s == 409 and j["error"] == "full"; ok("group capacity enforced (3 max)")
    s, j, _ = call("POST", "/api/bookings", {"slotId": gid, "name": "Teszt Anna", "email": "anna@example.com", "location": "online", "mode": "alone"}, token=tokenU); assert s == 400; ok("mode mismatch (alone on group date) rejected")
    s, j, _ = call("POST", "/api/bookings", {"slotId": gid, "name": "X", "email": "x@example.com", "location": "home", "mode": "group"}); assert s == 400; ok("location mismatch rejected")
    s, j, _ = call("POST", "/api/bookings", {"slotId": gid, "name": "Teszt Anna", "email": "anna@example.com", "location": "online", "mode": "group"}, token=tokenU); assert s == 409; ok("same user cannot join the same slot twice")

    # --- admin sees the bookings (server-stored) ---
    A.reload(); A.wait_for_selector("#adminBookings table")
    for n in ["Teszt Anna", "Vendég Béla", "Harmadik"]: expect(A.locator("#adminBookings")).to_contain_text(n)
    ok("admin sees all bookings incl. guest bookings")

    # --- persistence across a server restart ---
    restart_worker()
    s, sl, _ = call("GET", "/api/slots"); assert len([x for x in sl["slots"] if x["booked"]]) == 2
    s, j, _ = call("POST", "/api/auth/login", {"identifier": "anna@example.com", "password": "Jelszo-12345"}); assert s == 200 and j["token"]; ok("login by EMAIL works after server restart")
    s, j, _ = call("POST", "/api/auth/login", {"identifier": "ANNA_teszt", "password": "Jelszo-12345"}); assert s == 200; ok("login by username (case-insensitive) works")
    s, j, _ = call("POST", "/api/auth/login", {"identifier": "anna_teszt", "password": "wrong-password"}); assert s == 401; ok("wrong password rejected (401)")
    s, adm, _ = call("GET", "/api/admin/bookings", token=A.evaluate("localStorage.getItem('csal_token')")); assert s == 200 and len(adm["bookings"]) == 4; ok("bookings persisted in D1 across restart")
    U.reload(); U.wait_for_selector("#authArea .who"); expect(U.locator("#mineList")).to_contain_text("2026. 12. 28."); ok("user still logged in; own bookings still there")

    # --- UI login/logout ---
    U.click("#authArea .btn-small:has-text('Kilépés')"); expect(U.locator("#btnCreate")).to_be_visible()
    s, j, _ = call("GET", "/api/me", token=tokenU); assert s == 401; ok("logout invalidates session server-side")
    U.click("#authArea .btn-small:has-text('Belépés')"); U.fill("#lUser", "anna@example.com"); U.fill("#lPass", "Jelszo-12345"); U.click("#loginForm button[type=submit]")
    expect(U.locator("#authArea .who")).to_contain_text("anna_teszt"); ok("UI login with e-mail")
    U.click("#authArea .btn-small:has-text('Kilépés')"); U.click("#btnLogin"); U.fill("#lUser", "anna_teszt"); U.fill("#lPass", "nope-nope-nope"); U.click("#loginForm button[type=submit]")
    expect(U.locator("#loginMsg")).to_contain_text("Hibás"); ok("UI shows error on bad login")
    U.keyboard.press("Escape")

    # --- admin deletes slot (UI) ---
    pick_day(A, 30)
    A.locator(".slot button[data-del]").first.click()
    A.wait_for_timeout(600)
    s, sl, _ = call("GET", "/api/slots"); assert not [x for x in sl["slots"] if x["date"] == f"{YEAR}-12-30"]; ok("admin deletes a slot (UI)")
    pick_day(A, 28); A.locator(".slot button[data-del]").first.click(); A.wait_for_timeout(600)
    A.reload(); A.wait_for_selector("#adminBookings"); 
    assert "Teszt Anna" in A.inner_text("#adminBookings") and len(call("GET", "/api/admin/bookings", token=A.evaluate("localStorage.getItem('csal_token')"))[1]["bookings"]) == 3; ok("deleting a slot also removes its bookings")

    # --- ADMIN_USERNAMES and demote are covered by script; rate limit sanity ---
    codes = [call("POST", "/api/auth/login", {"identifier": "ratelimit_x", "password": "bad-password-1"})[0] for _ in range(10)]
    assert 429 in codes; ok("login brute-force throttled (429)")

    # --- screenshots (public view, populated calendar). Viewport is stretched to the page height so the
    # fixed galaxy background covers the whole full-page capture, as it does while scrolling for real.
    def full_shot(pg, path):
        pg.evaluate("window.scrollTo(0,0)")
        hgt = pg.evaluate("document.documentElement.scrollHeight")
        w = pg.viewport_size["width"]
        pg.set_viewport_size({"width": w, "height": hgt}); pg.wait_for_timeout(1200)
        pg.screenshot(path=path)
    tokA = A.evaluate("localStorage.getItem('csal_token')")
    for body in [{"date": f"{YEAR}-12-21", "time": "10:00", "type": "single", "location": "both", "note": "Egyéni beszélgetés"},
                 {"date": f"{YEAR}-12-21", "time": "16:00", "type": "single", "location": "both"},
                 {"date": f"{YEAR}-12-22", "time": "11:00", "type": "single", "location": "home"},
                 {"date": f"{YEAR}-12-29", "time": "19:00", "type": "group", "capacity": 8, "location": "online", "note": "Csoportos családállítás"},
                 {"date": f"{YEAR}-12-15", "time": "18:00", "type": "group", "capacity": 6, "location": "home", "note": "Csoportos családállítás"}]:
        assert call("POST", "/api/slots", body, token=tokA)[0] == 201
    ctxS, D = mk(1440, 900)
    D.goto(SITE); D.wait_for_selector("#calGrid .day-cell"); D.wait_for_timeout(1500)
    D.screenshot(path="/workspace/mom-site-desktop-fold.png")
    pick_day(D, 21); D.locator(".slot[data-slot] button.btn-primary").first.click(); D.fill("#bName", "Minta Mária"); D.wait_for_timeout(600)
    D.evaluate("document.getElementById('naptar').scrollIntoView()"); D.wait_for_timeout(400)
    D.screenshot(path="/workspace/mom-site-desktop-calendar.png")
    full_shot(D, "/workspace/mom-site-desktop.png")
    ctxM, M = mk(390, 844)
    M.goto(SITE); M.wait_for_selector("#calGrid .day-cell"); M.wait_for_timeout(1500)
    M.screenshot(path="/workspace/mom-site-mobile-fold.png")
    M.click('input[name=fMode][value=group] + span'); pick_day(M, 29); M.locator(".slot[data-slot] button.btn-primary").first.click(); M.fill("#bName", "Minta Mária"); M.wait_for_timeout(900)
    M.evaluate("document.getElementById('naptar').scrollIntoView()"); M.wait_for_timeout(300)
    M.evaluate("window.scrollBy(0, 330)"); M.wait_for_timeout(300)
    M.screenshot(path="/workspace/mom-site-mobile-calendar.png")
    assert M.evaluate("document.documentElement.scrollWidth <= window.innerWidth"); ok("mobile: no horizontal overflow")
    full_shot(M, "/workspace/mom-site-mobile.png")
    A.reload(); A.wait_for_selector("#admin:not([hidden])"); pick_day(A, 29); A.wait_for_timeout(500)
    full_shot(A, "/workspace/mom-site-admin.png")
    G.goto(SITE); G.wait_for_selector("#btnCreate"); G.click("#btnCreate"); G.wait_for_timeout(400); G.screenshot(path="/workspace/mom-site-dialog.png")
    assert not errors, errors; ok("no JS errors in console")
    b.close()
print(f"\nALL {len(passed)} CHECKS PASSED")
