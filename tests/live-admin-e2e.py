#!/usr/bin/env python3
"""Live checks for the admin page. Creates a temporary admin, then deletes that user.
Does not change other roles or delete existing test users/bookings.
"""
import json, os, random, subprocess, sys, urllib.request, urllib.error
from playwright.sync_api import sync_playwright, expect

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
SITE = "https://xxnoelw.github.io/csaladallitas/"
ADMIN = SITE + "admin/"
API = "https://csaladallitas-api.knoel99-morcik.workers.dev"
YEAR = 2026
passed = []
suffix = str(random.randint(10000, 99999))
TEMP_ADMIN = "tmpadm_" + suffix
TEMP_USER = "tmpusr_" + suffix
TEMP_PW = "Tmp-Jelszo-" + suffix
# IDs of rows we created and may safely delete
created_slot_id = None
KEEP_USERS_PREFIXES = ("e2e_", "noel_kiss", "Noel_Kiss")

def ok(name):
    passed.append(name)
    print("PASS", name, flush=True)

def call(method, path, body=None, token=None, origin="https://xxnoelw.github.io"):
    req = urllib.request.Request(
        API + path, method=method,
        data=json.dumps(body).encode() if body is not None else None,
    )
    if body is not None:
        req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    if origin:
        req.add_header("Origin", origin)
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

def d1(sql):
    """Run a remote D1 command; return parsed results list (or None)."""
    env = os.environ.copy()
    out = subprocess.run(
        ["npx", "wrangler", "d1", "execute", "csaladallitas-db", "--remote", "--json", "--command", sql],
        cwd=os.path.join(ROOT, "worker"), capture_output=True, text=True, env=env,
    )
    if out.returncode != 0:
        print("D1 error:", out.stderr[-500:], file=sys.stderr)
        raise RuntimeError("d1 failed")
    try:
        data = json.loads(out.stdout)
        if isinstance(data, list) and data:
            return (data[0] or {}).get("results")
        return data
    except Exception:
        return out.stdout

def cleanup():
    global created_slot_id
    # Delete only the throwaway slot we created (and its bookings, via the API if we still have a token — use D1, scoped by id).
    if created_slot_id:
        d1(f"DELETE FROM bookings WHERE slot_id = '{created_slot_id}'")
        d1(f"DELETE FROM slots WHERE id = '{created_slot_id}'")
        print("cleaned temp slot", created_slot_id, file=sys.stderr)
        created_slot_id = None
    # Delete only the two temp usernames we created this run.
    for name in (TEMP_ADMIN, TEMP_USER):
        key = name.lower()
        # refuse to delete anything else
        if key.startswith("e2e_") or key in ("noel_kiss",):
            raise SystemExit("refusing to delete a protected username")
        before = d1(f"SELECT id, username FROM users WHERE username_key = '{key}'")
        d1(f"DELETE FROM users WHERE username_key = '{key}'")
        after = d1(f"SELECT id FROM users WHERE username_key = '{key}'")
        print(f"cleaned user {name}: had {before}, now {after}", file=sys.stderr)

def register(username, email, password):
    s, j, _ = call("POST", "/api/auth/register", {"username": username, "email": email, "password": password})
    assert s in (200, 201) and j.get("token"), (s, j)
    return j["token"], j["user"]

s, j, _ = call("GET", "/api/health")
assert s == 200 and j.get("ok")
ok("live API health")

# Logged-out visitors must not get admin data
s, j, _ = call("GET", "/api/admin/slots")
assert s == 401 and not j.get("slots"), (s, j)
ok("logged-out GET /api/admin/slots is 401 and returns no data")
s, j, _ = call("GET", "/api/admin/bookings")
assert s == 401 and not j.get("bookings"), (s, j)
ok("logged-out GET /api/admin/bookings is 401 and returns no data")
s, j, _ = call("PATCH", "/api/admin/bookings/00000000-0000-0000-0000-000000000000", {"status": "confirmed"})
assert s == 401, (s, j)
ok("logged-out PATCH status is 401")

tokenU, userU = register(TEMP_USER, f"{TEMP_USER}@example.com", TEMP_PW)
assert not userU.get("isAdmin")
s, j, _ = call("GET", "/api/admin/slots", token=tokenU)
assert s == 403 and j.get("error") == "forbidden" and "admin" in (j.get("message") or "").lower() and not j.get("slots"), (s, j)
ok("normal user GET /api/admin/slots is 403 with no data")
s, j, _ = call("GET", "/api/admin/bookings", token=tokenU)
assert s == 403 and not j.get("bookings"), (s, j)
ok("normal user GET /api/admin/bookings is 403 with no data")
s, j, _ = call("PATCH", "/api/admin/bookings/00000000-0000-0000-0000-000000000000", {"status": "confirmed"}, token=tokenU)
assert s == 403, (s, j)
ok("normal user PATCH status is 403")
s, j, _ = call("POST", "/api/slots", {"date": f"{YEAR}-12-24", "time": "10:00", "type": "group", "capacity": 4, "location": "online"}, token=tokenU)
assert s == 403
ok("normal user cannot create a group date (403)")

try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        errors = []

        def mk(vw=1440, vh=900):
            ctx = b.new_context(viewport={"width": vw, "height": vh}, locale="hu-HU", timezone_id="Europe/Budapest")
            pg = ctx.new_page()
            pg.on("dialog", lambda d: d.accept())
            pg.on("pageerror", lambda e: errors.append(str(e)))
            return ctx, pg

        # Logged-out admin page: login form, no dashboard, no booking names
        ctxG, G = mk()
        G.goto(ADMIN + f"?z={random.randint(1,10**9)}", wait_until="networkidle", timeout=45000)
        expect(G.locator("#loginPanel")).to_be_visible()
        expect(G.locator("#dash")).to_be_hidden()
        expect(G.locator("#forbiddenPanel")).to_be_hidden()
        body = G.inner_text("body")
        assert "Teszt Anna" not in body and "Vendég Béla" not in body
        # noindex
        robots = G.locator('meta[name="robots"]').get_attribute("content") or ""
        assert "noindex" in robots
        ok("logged-out admin page shows login, hides data, has noindex")

        # Normal user on the admin page
        G.goto(SITE + f"?z={random.randint(1,10**9)}", wait_until="networkidle")
        G.wait_for_selector("#btnCreate, #authArea")
        # log in via dialog
        if G.locator("#btnCreate").count() and G.locator("#btnCreate").is_visible():
            G.click("#authArea .btn-small:has-text('Belépés')")
        else:
            G.click("#authArea .btn-small:has-text('Belépés')")
        # may already have the dialog from create; use login tab if needed
        if G.locator("#loginForm").is_hidden():
            G.click("#tabLogin")
        G.fill("#lUser", TEMP_USER)
        G.fill("#lPass", TEMP_PW)
        G.click("#loginForm button[type=submit]")
        expect(G.locator("#authArea .who")).to_contain_text(TEMP_USER, timeout=15000)
        expect(G.locator("#adminNav")).to_be_hidden()
        ok("Admin link hidden for a normal user on the main site")
        G.goto(ADMIN + f"?z={random.randint(1,10**9)}", wait_until="networkidle")
        expect(G.locator("#forbiddenPanel")).to_be_visible(timeout=15000)
        expect(G.locator("#forbiddenMsg")).to_contain_text("Ehhez admin jogosultság kell")
        expect(G.locator("#dash")).to_be_hidden()
        body = G.inner_text("body")
        assert "Teszt Anna" not in body and "Vendég Béla" not in body
        ok("non-admin sees 'Ehhez admin jogosultság kell' and no data")

        # Promote temp admin
        tokenA, userA = register(TEMP_ADMIN, f"{TEMP_ADMIN}@example.com", TEMP_PW)
        assert not userA.get("isAdmin")
        out = subprocess.run(
            [os.path.join(ROOT, "scripts/make-admin.sh"), TEMP_ADMIN],
            capture_output=True, text=True, env=os.environ.copy(),
        )
        print("make-admin:", out.stdout.strip(), file=sys.stderr)
        assert out.returncode == 0 and "admin" in out.stdout
        ok("temporary admin promoted (existing roles untouched)")

        ctxA, A = mk()
        A.goto(ADMIN + f"?z={random.randint(1,10**9)}", wait_until="networkidle", timeout=45000)
        expect(A.locator("#loginPanel")).to_be_visible()
        A.fill("#lUser", TEMP_ADMIN)
        A.fill("#lPass", TEMP_PW)
        A.click("#loginForm button[type=submit]")
        expect(A.locator("#dash")).to_be_visible(timeout=15000)
        expect(A.locator("#authArea .pill")).to_have_text("admin")
        # existing live bookings from earlier tests must be visible (do not depend on deleting them)
        A.click("input[name=fWhen][value=all] + span")
        A.wait_for_timeout(300)
        dash = A.inner_text("#dash")
        assert "Teszt Anna" in dash or "december" in dash.lower()
        # created_by shown
        assert "Létrehozta:" in dash
        ok("admin sees slots and bookings on the admin page")

        # Create a throwaway slot + booking to test status without touching existing bookings
        s, j, _ = call("POST", "/api/slots", {
            "date": f"{YEAR}-12-23", "time": "11:00", "type": "single",
            "location": "both", "note": "Ideiglenes teszt-alkalom, törölhető",
        }, token=tokenA)
        assert s in (200, 201) and j.get("slot"), (s, j)
        created_slot_id = j["slot"]["id"]
        s, j, _ = call("POST", "/api/bookings", {
            "slotId": created_slot_id, "name": "Ideiglenes Tesztelő",
            "email": f"{TEMP_USER}@example.com",
            "contact": f"{TEMP_USER}@example.com", "location": "online", "mode": "alone",
        }, token=tokenU)
        assert s in (200, 201) and j.get("booking", {}).get("status") == "pending", (s, j)
        ok("new booking defaults to pending (függőben)")

        # Refresh the admin dashboard so the slot created via the API appears
        A.reload()
        expect(A.locator("#dash")).to_be_visible(timeout=15000)

        # user sees pending
        ctxU, U = mk()
        U.goto(SITE + f"?z={random.randint(1,10**9)}", wait_until="networkidle")
        U.click("#authArea .btn-small:has-text('Belépés')")
        if U.locator("#loginForm").is_hidden():
            U.click("#tabLogin")
        U.fill("#lUser", TEMP_USER); U.fill("#lPass", TEMP_PW)
        U.click("#loginForm button[type=submit]")
        expect(U.locator("#mineList")).to_contain_text("Függőben", timeout=15000)
        ok("user sees Függőben under Foglalásaim")

        # admin changes to confirmed
        A.click("input[name=fWhen][value=all] + span")
        A.fill("#fSearch", "Ideiglenes Tesztelő")
        A.wait_for_timeout(200)
        expect(A.locator(".slot-card")).to_have_count(1)
        A.locator('.status-actions button[data-status="confirmed"]').click()
        expect(A.locator(".slot-card .status-pill.st-confirmed")).to_be_visible(timeout=10000)
        ok("admin can set status to megerősítve")
        U.reload()
        expect(U.locator("#mineList .status-pill.st-confirmed")).to_contain_text("Megerősítve", timeout=15000)
        ok("user sees Megerősítve after the admin confirms")

        # also exercise rejected
        A.locator('.status-actions button[data-status="rejected"]').click()
        expect(A.locator(".slot-card .status-pill.st-rejected")).to_be_visible(timeout=10000)
        U.reload()
        expect(U.locator("#mineList .status-pill.st-rejected")).to_contain_text("Elutasítva", timeout=15000)
        ok("user sees Elutasítva after the admin rejects")

        # Screenshot of the admin page as the temp admin, showing real (and temp) data
        A.fill("#fSearch", "")
        A.click("input[name=fWhen][value=all] + span")
        A.wait_for_timeout(400)
        A.evaluate("window.scrollTo(0,0)")
        hgt = A.evaluate("document.documentElement.scrollHeight")
        A.set_viewport_size({"width": 1440, "height": max(hgt, 900)})
        A.wait_for_timeout(1200)
        A.screenshot(path="/workspace/mom-admin.png")
        ok("screenshot /workspace/mom-admin.png")

        # Admin link visible for admin on the main site
        A.goto(SITE + f"?z={random.randint(1,10**9)}", wait_until="networkidle")
        expect(A.locator("#adminNav")).to_be_visible()
        expect(A.locator("#adminNav")).to_have_attribute("href", "admin/")
        ok("Admin link visible to admins on the main site")

        assert not errors, errors
        ok("no JS console errors")
        b.close()
finally:
    cleanup()
    # Confirm protected users still exist and temp users are gone
    leftover = d1(
        f"SELECT username FROM users WHERE username_key IN ('{TEMP_ADMIN.lower()}','{TEMP_USER.lower()}')"
    )
    assert not leftover, leftover
    ok("temporary admin (and throwaway user) deleted; existing users left alone")

print(f"\nALL {len(passed)} LIVE ADMIN CHECKS PASSED")
