(function () {
  "use strict";
  var CFG = window.APP_CONFIG || {};
  var API = String(CFG.apiBase || "").replace(/\/+$/, "");
  var TOKEN_KEY = "csal_token", NAME_KEY = "csal_name", EMAIL_KEY = "csal_email";
  var EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
  var MONTHS = ["január", "február", "március", "április", "május", "június", "július", "augusztus", "szeptember", "október", "november", "december"];
  var DAYS = ["vasárnap", "hétfő", "kedd", "szerda", "csütörtök", "péntek", "szombat"];
  var SHORT = ["jan", "feb", "márc", "ápr", "máj", "jún", "júl", "aug", "szept", "okt", "nov", "dec"];
  var LOC = { online: "Online", home: "Személyesen (otthonában)", both: "Online vagy személyesen" };
  var STATUS_LABEL = { pending: "Függőben", confirmed: "Megerősítve", rejected: "Elutasítva" };
  function statusPill(st) {
    var k = STATUS_LABEL[st] ? st : "pending";
    return h("span", { class: "status-pill st-" + k, text: STATUS_LABEL[k] });
  }
  function emailCell(email, label) {
    var td = h("td", label ? { "data-label": label } : null);
    var e = (email || "").trim();
    if (!e) { td.textContent = "–"; return td; }
    td.appendChild(h("a", { href: "mailto:" + e, text: e }));
    return td;
  }

  var $ = function (id) { return document.getElementById(id); };
  function add(e, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { add(e, x); }); return; }
    e.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
  function h(tag, attrs) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (k === "class") e.className = attrs[k]; else if (k === "text") e.textContent = attrs[k];
      else if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== false && attrs[k] != null) e.setAttribute(k, attrs[k]);
    }
    for (var i = 2; i < arguments.length; i++) { add(e, arguments[i]); }
    return e;
  }
  var pad = function (n) { return (n < 10 ? "0" : "") + n; };
  var iso = function (y, m, d) { return y + "-" + pad(m + 1) + "-" + pad(d); };

  var S = {
    token: null, user: null, slots: [], year: Number(CFG.year) || 2026, month: 0,
    selDate: null, selSlot: null, fLoc: "online", fMode: "alone", adminBookings: [], mine: [],
    offline: false
  };
  try { S.token = localStorage.getItem(TOKEN_KEY); } catch (e) { /* storage blocked */ }

  /* ---------- API ---------- */
  var OFFLINE_MSG = "Hamarosan elérhető";
  function apiConfigured() {
    return !!API && API !== "REPLACE_WITH_API_URL" && /^https?:\/\//i.test(API);
  }
  function offlineResult() {
    return { ok: false, message: OFFLINE_MSG, _status: 0, _offline: true };
  }
  function setOffline(on) {
    S.offline = !!on;
    var b = $("offlineBanner");
    if (b) b.hidden = !S.offline;
  }
  function api(method, path, body) {
    if (!apiConfigured()) { setOffline(true); return Promise.resolve(offlineResult()); }
    var headers = {};
    if (body) headers["Content-Type"] = "application/json";
    if (S.token) headers["Authorization"] = "Bearer " + S.token;
    return fetch(API + path, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) {
        return r.text().then(function (t) {
          var j = {};
          try { j = t ? JSON.parse(t) : {}; } catch (e) { j = {}; }
          if (typeof j !== "object" || j === null || Array.isArray(j)) j = {};
          j._status = r.status;
          // Unreachable or non-API response (HTML 404, etc.): treat as temporarily unavailable.
          if (!r.ok && j.error == null && j.ok == null && j.message == null) return offlineResult();
          return j;
        });
      })
      .catch(function () { return offlineResult(); })
      .then(function (j) {
        if (j && j._offline) setOffline(true);
        else if (j && j._status && j._status >= 200 && j._status < 500) setOffline(false);
        return j;
      });
  }
  function toast(msg) {
    var t = $("toast"); t.textContent = msg; t.classList.add("show");
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.classList.remove("show"); }, 3400);
  }
  function setToken(t) {
    S.token = t;
    try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ }
  }

  /* ---------- auth UI ---------- */
  var dlg = $("authDlg");
  function openAuth(tab) {
    showTab(tab);
    ["regMsg", "loginMsg"].forEach(function (i) { $(i).textContent = S.offline ? OFFLINE_MSG : ""; });
    if (typeof dlg.showModal === "function") { if (!dlg.open) dlg.showModal(); } else dlg.setAttribute("open", "");
    setTimeout(function () { (tab === "login" ? $("lUser") : $("rUser")).focus(); }, 30);
  }
  function closeAuth() { if (dlg.close) dlg.close(); else dlg.removeAttribute("open"); }
  function showTab(tab) {
    var reg = tab !== "login";
    $("regForm").hidden = !reg; $("loginForm").hidden = reg;
    $("tabReg").classList.toggle("on", reg); $("tabLogin").classList.toggle("on", !reg);
    $("tabReg").setAttribute("aria-selected", reg); $("tabLogin").setAttribute("aria-selected", !reg);
    $("authTitle").textContent = reg ? "Fiók létrehozása" : "Belépés";
  }
  $("btnCreate").addEventListener("click", function () { openAuth("reg"); });
  $("btnLogin").addEventListener("click", function () { openAuth("login"); });
  $("authClose").addEventListener("click", closeAuth);
  $("tabReg").addEventListener("click", function () { showTab("reg"); });
  $("tabLogin").addEventListener("click", function () { showTab("login"); });
  dlg.addEventListener("click", function (e) { if (e.target === dlg) closeAuth(); });

  function afterAuth(res, msgEl) {
    if (!res.ok || !res.token) { msgEl.textContent = res.message || "Hiba történt."; return; }
    setToken(res.token); S.user = res.user; closeAuth();
    toast("Szia, " + res.user.username + "!");
    renderAuth(); loadAll();
  }
  $("regForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var msg = $("regMsg"); msg.textContent = "";
    var u = $("rUser").value.trim(), em = $("rEmail").value.trim(), p = $("rPass").value, p2 = $("rPass2").value;
    if (!/^[A-Za-z0-9_.-]{3,24}$/.test(u)) { msg.textContent = "A felhasználónév 3–24 karakter lehet (betű, szám, _ . -)."; return; }
    if (p.length < 8) { msg.textContent = "A jelszó legalább 8 karakter legyen."; return; }
    if (p !== p2) { msg.textContent = "A két jelszó nem egyezik."; return; }
    var btn = e.target.querySelector("button[type=submit]"); btn.disabled = true;
    api("POST", "/api/auth/register", { username: u, email: em, password: p }).then(function (r) { btn.disabled = false; afterAuth(r, msg); if (r.ok) e.target.reset(); });
  });
  $("loginForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var msg = $("loginMsg"); msg.textContent = "";
    var btn = e.target.querySelector("button[type=submit]"); btn.disabled = true;
    api("POST", "/api/auth/login", { identifier: $("lUser").value.trim(), password: $("lPass").value }).then(function (r) { btn.disabled = false; afterAuth(r, msg); if (r.ok) e.target.reset(); });
  });
  function logout() {
    api("POST", "/api/auth/logout").then(function () {
      setToken(null); S.user = null; S.mine = []; S.adminBookings = [];
      renderAuth(); loadAll(); toast("Kiléptél.");
    });
  }

  function renderAuth() {
    var a = $("authArea"); a.textContent = "";
    var bar = $("accountBar");
    if (S.user) {
      var who = h("span", { class: "who" }, "Bejelentkezve: ", h("b", { class: "uname", text: S.user.username }));
      if (S.user.isAdmin) who.appendChild(h("span", { class: "pill", text: "admin" }));
      a.appendChild(who);
      a.appendChild(h("button", { class: "btn btn-small", type: "button", onclick: logout, text: "Kilépés" }));
      bar.textContent = "";
      bar.appendChild(h("p", { class: "account-line" }, "Szia, ", h("strong", { text: S.user.username }), "! A fiókod kész – a foglalásaid lent, a „Foglalásaim” részben találod."));
      bar.appendChild(h("div", { class: "account-actions" }, h("a", { class: "btn btn-primary", href: "#naptar", style: "text-decoration:none;display:inline-block", text: "Időpontfoglalás" })));
    } else {
      a.appendChild(h("button", { class: "btn btn-small", type: "button", onclick: function () { openAuth("login"); }, text: "Belépés" }));
      bar.textContent = "";
      bar.appendChild(h("p", { class: "account-line" }, "Szeretnél később is visszatérni? ", h("strong", { text: "Hozz létre egy fiókot!" })));
      bar.appendChild(h("div", { class: "account-actions" },
        h("button", { class: "btn btn-primary", id: "btnCreate", type: "button", onclick: function () { openAuth("reg"); }, text: "Fiók létrehozása" }),
        h("button", { class: "btn btn-link", id: "btnLogin", type: "button", onclick: function () { openAuth("login"); }, text: "Már van fiókom" })));
    }
    $("admin").hidden = !(S.user && S.user.isAdmin);
    $("mine").hidden = !S.user;
    var nav = $("adminNav"); if (nav) nav.hidden = !(S.user && S.user.isAdmin);
  }

  /* ---------- data ---------- */
  function loadAll() {
    return api("GET", "/api/slots").then(function (r) {
      if (r.slots) { S.slots = r.slots; if (r.year) S.year = r.year; }
      else if (r._offline) { /* calendar still renders; banner + form messages explain */ }
      else if (r._status === 0) toast(r.message);
      renderCalendar();
      var jobs = [];
      if (S.user) jobs.push(loadMine());
      if (S.user && S.user.isAdmin) jobs.push(loadAdminBookings());
      return Promise.all(jobs);
    });
  }
  function loadMine() { return api("GET", "/api/bookings/mine").then(function (r) { S.mine = r.bookings || []; renderMine(); }); }
  function loadAdminBookings() { return api("GET", "/api/admin/bookings").then(function (r) { S.adminBookings = r.bookings || []; renderAdminBookings(); renderDay(); }); }

  /* ---------- calendar ---------- */
  var isAdmin = function () { return !!(S.user && S.user.isAdmin); };
  function matches(s) {
    if ((S.fMode === "alone") !== (s.type === "single")) return false;
    return s.location === "both" || s.location === S.fLoc;
  }
  function open(s) { return !s.past && s.spotsLeft > 0; }
  function slotsOn(date) { return S.slots.filter(function (s) { return s.date === date; }); }

  function renderMonthChips() {
    var box = $("monthChips"); box.textContent = "";
    for (var m = 0; m < 12; m++) (function (m) {
      var prefix = S.year + "-" + pad(m + 1);
      var has = S.slots.some(function (s) { return s.date.indexOf(prefix) === 0 && open(s) && matches(s); });
      box.appendChild(h("button", { type: "button", class: (m === S.month ? "on " : "") + (has ? "has" : ""), role: "tab", "aria-selected": m === S.month, onclick: function () { S.month = m; renderCalendar(); }, text: SHORT[m] }));
    })(m);
    var on = box.querySelector(".on"); if (on && on.scrollIntoView) { var l = on.offsetLeft - box.clientWidth / 2 + on.offsetWidth / 2; box.scrollLeft = Math.max(0, l); }
  }
  function renderCalendar() {
    $("yearLabel").textContent = S.year; $("fyear").textContent = S.year;
    $("monthTitle").textContent = S.year + ". " + MONTHS[S.month];
    $("prevM").disabled = S.month === 0; $("nextM").disabled = S.month === 11;
    renderMonthChips();
    var g = $("calGrid"); g.textContent = "";
    var first = new Date(Date.UTC(S.year, S.month, 1)).getUTCDay(); // 0=Sun
    var lead = (first + 6) % 7, days = new Date(Date.UTC(S.year, S.month + 1, 0)).getUTCDate();
    var today = todayIso();
    for (var i = 0; i < lead; i++) g.appendChild(h("span", { class: "day-cell blank" }));
    for (var d = 1; d <= days; d++) (function (d) {
      var date = iso(S.year, S.month, d), ss = slotsOn(date);
      var avail = ss.some(function (s) { return open(s) && matches(s); });
      var cls = "day-cell" + (avail ? " avail" : "") + (ss.length && !avail ? " has" : "") + (date < today ? " past" : "") + (date === today ? " today" : "") + (date === S.selDate ? " sel" : "");
      var label = S.year + ". " + MONTHS[S.month] + " " + d + "." + (avail ? " – van szabad időpont" : "");
      g.appendChild(h("button", { type: "button", class: cls, "aria-label": label, "aria-pressed": date === S.selDate, onclick: function () { selectDate(date); }, text: String(d) }));
    })(d);
  }
  function todayIso() {
    var p = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Budapest", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    return p;
  }
  function selectDate(date) {
    S.selDate = date; S.selSlot = null;
    $("bookOk").hidden = true;
    var sd = $("sDate"); if (sd && isAdmin()) sd.value = date;
    renderCalendar(); renderDay();
    if (window.matchMedia("(max-width:860px)").matches) $("dayPanel").scrollIntoView({ behavior: "smooth", block: "start" });
  }
  $("prevM").addEventListener("click", function () { if (S.month > 0) { S.month--; renderCalendar(); } });
  $("nextM").addEventListener("click", function () { if (S.month < 11) { S.month++; renderCalendar(); } });

  function bookersOf(slotId) { return S.adminBookings.filter(function (b) { return b.slot_id === slotId; }); }

  function renderDay() {
    var title = $("dayTitle"), list = $("slotList"); list.textContent = "";
    if (!S.selDate) { title.textContent = "Válassz egy napot a naptárban"; $("bookForm").hidden = true; return; }
    var p = S.selDate.split("-").map(Number);
    var wd = DAYS[new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay()];
    title.textContent = p[0] + ". " + MONTHS[p[1] - 1] + " " + p[2] + ", " + wd;
    var all = slotsOn(S.selDate);
    var shown = isAdmin() ? all : all.filter(function (s) { return !s.past && matches(s); });
    if (!shown.length) {
      list.appendChild(h("p", { class: "muted", text: all.length && !isAdmin()
        ? "Erre a napra a jelenlegi választásodhoz nincs elérhető időpont. Próbálj másik helyszínt vagy módot, vagy válassz másik napot."
        : "Erre a napra még nincs meghirdetett időpont." }));
    }
    shown.forEach(function (s) {
      var can = open(s) && matches(s);
      var meta = h("div", { class: "meta" },
        h("span", { class: "tag " + s.type, text: s.type === "group" ? "Csoportos" : "Egyéni" }),
        LOC[s.location],
        h("br"),
        s.type === "group" ? (s.spotsLeft > 0 ? s.spotsLeft + " szabad hely a(z) " + s.capacity + "-ből" : "Betelt") : (s.spotsLeft > 0 ? "Szabad" : "Foglalt"),
        s.past ? " · elmúlt" : "", s.mine ? " · már jelentkeztél" : "",
        s.note ? h("br") : null, s.note ? s.note : null);
      var row = h("div", { class: "slot" + (S.selSlot === s.id ? " sel" : ""), "data-slot": s.id }, h("span", { class: "time", text: s.time }), meta);
      if (can && !s.mine) row.appendChild(h("button", { class: "btn btn-primary", type: "button", onclick: function () { chooseSlot(s.id); }, text: s.type === "group" ? "Csatlakozom" : "Kiválasztom" }));
      else if (!isAdmin() && !s.past) row.appendChild(h("span", { class: "muted", text: s.mine ? "✓" : "Nem elérhető" }));
      if (isAdmin()) {
        row.appendChild(h("button", { class: "btn btn-small btn-danger", type: "button", "data-del": s.id, onclick: function () { delSlot(s); }, text: "Törlés" }));
        var bs = bookersOf(s.id);
        row.appendChild(h("div", { class: "names" }, bs.length ? "Jelentkezők: " + bs.map(function (b) { return b.name + " (" + (b.location === "online" ? "online" : "személyes") + ")"; }).join(", ") : "Még nincs jelentkező."));
      }
      list.appendChild(row);
    });
    renderBookForm();
  }
  function chooseSlot(id) {
    S.selSlot = id; $("bookOk").hidden = true; $("bookMsg").textContent = "";
    renderDay();
    var f = $("bookForm");
    if (!$("bName").value) $("bName").value = lastName();
    if (!$("bEmail").value) $("bEmail").value = lastEmail();
    setTimeout(function () { ($("bName").value ? $("bEmail") : $("bName")).focus({ preventScroll: true }); f.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, 60);
  }
  function lastName() { try { return localStorage.getItem(NAME_KEY) || (S.user ? S.user.username : ""); } catch (e) { return S.user ? S.user.username : ""; } }
  function lastEmail() {
    try { return localStorage.getItem(EMAIL_KEY) || (S.user && S.user.email ? S.user.email : ""); }
    catch (e) { return S.user && S.user.email ? S.user.email : ""; }
  }
  function renderBookForm() {
    var f = $("bookForm"), s = S.slots.filter(function (x) { return x.id === S.selSlot; })[0];
    if (!s) { f.hidden = true; return; }
    f.hidden = false;
    $("chosenSummary").textContent = s.date.replace(/-/g, ". ") + ". " + s.time + " · " + (S.fMode === "group" ? "Csoportban" : "Egyedül") + " · " + (S.fLoc === "online" ? "Online" : "Személyesen (otthonában)");
  }
  $("bookForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var msg = $("bookMsg"); msg.textContent = "";
    var name = $("bName").value.trim();
    var email = $("bEmail").value.trim();
    if (!name) { msg.textContent = "Add meg a neved."; $("bName").focus(); return; }
    if (!email) { msg.textContent = "Add meg az e-mail címed."; $("bEmail").focus(); return; }
    if (!EMAIL_RE.test(email)) { msg.textContent = "Az e-mail cím nem érvényes."; $("bEmail").focus(); return; }
    var s = S.slots.filter(function (x) { return x.id === S.selSlot; })[0]; if (!s) return;
    var btn = $("bookBtn"); btn.disabled = true;
    api("POST", "/api/bookings", { slotId: s.id, name: name, email: email, contact: $("bContact").value.trim(), location: S.fLoc, mode: S.fMode }).then(function (r) {
      btn.disabled = false;
      if (!r.ok) { msg.textContent = r.message || "A foglalás nem sikerült."; if (r.error === "full" || r.error === "not_found") loadAll(); return; }
      try { localStorage.setItem(NAME_KEY, name); localStorage.setItem(EMAIL_KEY, email); } catch (e2) { /* ignore */ }
      var ok = $("bookOk"); ok.textContent = "";
      ok.appendChild(h("b", { text: "Köszönjük, " + name + "! " }));
      ok.appendChild(document.createTextNode("A foglalásodat rögzítettük: " + r.booking.date.replace(/-/g, ". ") + ". " + r.booking.time + " · " + (r.booking.mode === "group" ? "csoportban" : "egyedül") + " · " + (r.booking.location === "online" ? "online" : "személyesen") + "."));
      if (!S.user) ok.appendChild(document.createTextNode(" Ha később is látni szeretnéd a foglalásaidat, hozz létre egy fiókot."));
      ok.hidden = false; $("bookForm").hidden = true; S.selSlot = null; $("bContact").value = "";
      loadAll();
    });
  });
  function applyFilters() { S.selSlot = null; $("bookOk").hidden = true; renderCalendar(); renderDay(); }
  document.querySelectorAll("input[name=fLoc]").forEach(function (r) { r.addEventListener("change", function () { S.fLoc = r.value; applyFilters(); }); });
  document.querySelectorAll("input[name=fMode]").forEach(function (r) { r.addEventListener("change", function () { S.fMode = r.value; applyFilters(); }); });

  /* ---------- my bookings ---------- */
  function renderMine() {
    var box = $("mineList"); box.textContent = "";
    if (!S.mine.length) { box.appendChild(h("p", { class: "muted", text: "Még nincs foglalásod." })); return; }
    var t = h("table", { class: "table" }, h("thead", null, h("tr", null, h("th", { text: "Időpont" }), h("th", { text: "Mód" }), h("th", { text: "Hol" }), h("th", { text: "Állapot" }), h("th"))));
    var tb = h("tbody");
    S.mine.forEach(function (b) {
      tb.appendChild(h("tr", { "data-booking": b.id }, h("td", { text: b.date.replace(/-/g, ". ") + ". " + b.time }), h("td", { text: b.mode === "group" ? "Csoportban" : "Egyedül" }), h("td", { text: b.location === "online" ? "Online" : "Személyesen" }),
        h("td", null, statusPill(b.status)),
        h("td", null, h("button", { class: "btn btn-small btn-danger", type: "button", text: "Lemondás", onclick: function () {
          if (!confirm("Biztosan lemondod ezt a foglalást?")) return;
          api("DELETE", "/api/bookings/" + b.id).then(function (r) { toast(r.ok ? "A foglalást lemondtad." : (r.message || "Hiba")); loadAll(); });
        } }))));
    });
    t.appendChild(tb); box.appendChild(h("div", { class: "table-wrap" }, t));
  }

  /* ---------- admin ---------- */
  $("sType").addEventListener("change", function () {
    var g = $("sType").value === "group"; $("capWrap").hidden = !g;
    if (g && $("sLoc").value === "both") $("sLoc").value = "online";
    Array.prototype.forEach.call($("sLoc").options, function (o) { if (o.value === "both") o.disabled = g; });
  });
  $("slotForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var msg = $("slotMsg"); msg.className = "form-msg inline"; msg.textContent = "";
    var type = $("sType").value;
    api("POST", "/api/slots", { date: $("sDate").value, time: $("sTime").value, type: type, capacity: type === "group" ? Number($("sCap").value) : 1, location: $("sLoc").value, note: $("sNote").value.trim() }).then(function (r) {
      if (!r.ok) { msg.textContent = r.message || "Nem sikerült."; return; }
      msg.className = "form-msg inline ok"; msg.textContent = "Létrehozva ✓"; $("sNote").value = "";
      if (r.slot) { var p = r.slot.date.split("-").map(Number); S.month = p[1] - 1; S.selDate = r.slot.date; }
      loadAll().then(renderDay);
    });
  });
  function delSlot(s) {
    if (!confirm("Biztosan törlöd ezt az időpontot (" + s.date + " " + s.time + ")? A hozzá tartozó foglalások is törlődnek.")) return;
    api("DELETE", "/api/slots/" + s.id).then(function (r) { toast(r.ok ? "Időpont törölve." : (r.message || "Hiba")); S.selSlot = null; loadAll().then(renderDay); });
  }
  function renderAdminBookings() {
    var box = $("adminBookings"); box.textContent = "";
    if (!S.adminBookings.length) { box.appendChild(h("p", { class: "muted", text: "Még nincs foglalás." })); return; }
    var t = h("table", { class: "table" }, h("thead", null, h("tr", null, ["Időpont", "Név", "E-mail", "Elérhetőség", "Típus", "Hol", "Fiók", "Állapot", ""].map(function (x) { return h("th", { text: x }); }))));
    var tb = h("tbody");
    S.adminBookings.forEach(function (b) {
      tb.appendChild(h("tr", { "data-booking": b.id }, h("td", { text: b.date.replace(/-/g, ". ") + ". " + b.time }), h("td", { text: b.name }), emailCell(b.email), h("td", { text: b.contact || "–" }),
        h("td", { text: b.mode === "group" ? "Csoport" : "Egyéni" }), h("td", { text: b.location === "online" ? "Online" : "Személyes" }), h("td", { text: b.username || "vendég" }), h("td", null, statusPill(b.status)),
        h("td", null, h("button", { class: "btn btn-small btn-danger", type: "button", text: "Törlés", onclick: function () {
          if (!confirm("Törlöd ezt a foglalást?")) return;
          api("DELETE", "/api/bookings/" + b.id).then(function () { loadAll(); });
        } }))));
    });
    t.appendChild(tb); box.appendChild(h("div", { class: "table-wrap" }, t));
  }

  /* ---------- init ---------- */
  function init() {
    var now = todayIso();
    S.month = Number(now.slice(0, 4)) === S.year ? Number(now.slice(5, 7)) - 1 : 0;
    showTab("reg"); renderAuth(); renderCalendar(); renderDay();
    var p = S.token ? api("GET", "/api/me").then(function (r) {
      if (r.ok && r.user) S.user = r.user; else if (r._status === 401) setToken(null);
      renderAuth();
    }) : Promise.resolve();
    p.then(loadAll);
  }
  init();
})();
