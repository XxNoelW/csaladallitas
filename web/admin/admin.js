(function () {
  "use strict";
  var CFG = window.APP_CONFIG || {};
  var API = String(CFG.apiBase || "").replace(/\/+$/, "");
  var TOKEN_KEY = "csal_token";
  var MONTHS = ["január", "február", "március", "április", "május", "június", "július", "augusztus", "szeptember", "október", "november", "december"];
  var LOC = { online: "Online", home: "Személyesen (otthonában)", both: "Online vagy személyesen" };
  var STATUS_LABEL = { pending: "Függőben", confirmed: "Megerősítve", rejected: "Elutasítva" };
  var STATUS_ORDER = ["pending", "confirmed", "rejected"];

  var $ = function (id) { return document.getElementById(id); };
  function add(e, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { add(e, x); }); return; }
    e.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
  function h(tag, attrs) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (k === "class") e.className = attrs[k];
      else if (k === "text") e.textContent = attrs[k];
      else if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== false && attrs[k] != null) e.setAttribute(k, attrs[k]);
    }
    for (var i = 2; i < arguments.length; i++) add(e, arguments[i]);
    return e;
  }
  function toast(msg) {
    var t = $("toast"); t.textContent = msg; t.classList.add("show");
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.classList.remove("show"); }, 3400);
  }
  function statusPill(st) {
    var k = STATUS_LABEL[st] ? st : "pending";
    return h("span", { class: "status-pill st-" + k, text: STATUS_LABEL[k] });
  }
  function emailCell(email, label) {
    var td = h("td", { "data-label": label || "E-mail" });
    var e = (email || "").trim();
    if (!e) { td.textContent = "–"; return td; }
    td.appendChild(h("a", { href: "mailto:" + e, text: e }));
    return td;
  }
  function fmtDate(date) {
    var p = (date || "").split("-").map(Number);
    if (p.length !== 3 || !p[0]) return date || "—";
    return p[0] + ". " + MONTHS[p[1] - 1] + " " + p[2] + ".";
  }
  function fmtWhen(iso) {
    if (!iso) return "—";
    try {
      return new Intl.DateTimeFormat("hu-HU", {
        timeZone: "Europe/Budapest", year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23"
      }).format(new Date(iso));
    } catch (e) { return iso; }
  }
  function todayIso() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Budapest", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }

  var S = { token: null, user: null, slots: [], when: "upcoming", status: "", q: "" };
  try { S.token = localStorage.getItem(TOKEN_KEY); } catch (e) { /* ignore */ }

  function apiConfigured() {
    return !!API && API !== "REPLACE_WITH_API_URL" && /^https?:\/\//i.test(API);
  }
  function api(method, path, body) {
    if (!apiConfigured()) return Promise.resolve({ ok: false, message: "Hamarosan elérhető", _status: 0 });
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
          return j;
        });
      })
      .catch(function () { return { ok: false, message: "Hamarosan elérhető", _status: 0 }; });
  }
  function setToken(t) {
    S.token = t;
    try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ }
  }

  function renderAuth() {
    var a = $("authArea"); a.textContent = "";
    if (S.user) {
      a.appendChild(h("span", { class: "who" }, "Bejelentkezve: ", h("b", { class: "uname", text: S.user.username }),
        S.user.isAdmin ? h("span", { class: "pill", text: "admin" }) : null));
      a.appendChild(h("button", { class: "btn btn-small", type: "button", onclick: logout, text: "Kilépés" }));
    }
  }

  function showOnly(id) {
    ["loginPanel", "forbiddenPanel", "dash"].forEach(function (k) { $(k).hidden = k !== id; });
  }

  function logout() {
    api("POST", "/api/auth/logout").then(function () {
      setToken(null); S.user = null; S.slots = [];
      $("slotList").textContent = "";
      renderAuth(); showOnly("loginPanel"); toast("Kiléptél.");
    });
  }

  $("loginForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var msg = $("loginMsg"); msg.textContent = "";
    var btn = e.target.querySelector("button[type=submit]"); btn.disabled = true;
    api("POST", "/api/auth/login", { identifier: $("lUser").value.trim(), password: $("lPass").value }).then(function (r) {
      btn.disabled = false;
      if (!r.ok || !r.token) { msg.textContent = r.message || "Hiba történt."; return; }
      setToken(r.token); S.user = r.user; e.target.reset();
      renderAuth();
      if (!r.user.isAdmin) { showForbidden(); return; }
      loadDash();
    });
  });

  function showForbidden() {
    S.slots = [];
    $("slotList").textContent = "";
    $("forbiddenMsg").textContent = "Ehhez admin jogosultság kell.";
    showOnly("forbiddenPanel");
  }

  function loadDash() {
    return api("GET", "/api/admin/slots").then(function (r) {
      if (r._status === 401) { setToken(null); S.user = null; renderAuth(); showOnly("loginPanel"); return; }
      if (r._status === 403 || (S.user && !S.user.isAdmin)) { showForbidden(); return; }
      if (!r.slots) { toast(r.message || "Nem sikerült betölteni az adatokat."); if (r._status === 403) showForbidden(); return; }
      S.slots = r.slots;
      showOnly("dash");
      renderList();
    });
  }

  function matchBooking(b) {
    if (S.status && b.status !== S.status) return false;
    var q = S.q;
    if (!q) return true;
    var hay = ((b.name || "") + " " + (b.username || "") + " " + (b.email || "") + " " + (b.contact || "")).toLowerCase();
    return hay.indexOf(q) !== -1;
  }
  function visibleSlots() {
    var today = todayIso();
    return S.slots.filter(function (s) {
      if (S.when === "upcoming" && s.date < today) return false;
      var books = (s.bookings || []).filter(matchBooking);
      if (S.status || S.q) return books.length > 0;
      return true;
    });
  }

  function renderList() {
    var list = $("slotList"); list.textContent = "";
    var shown = visibleSlots();
    $("resultCount").textContent = shown.length ? (shown.length + " alkalom") : "Nincs a szűrésnek megfelelő alkalom.";
    shown.forEach(function (s) {
      var books = (s.bookings || []).filter(matchBooking);
      var created = s.created_by ? s.created_by : "—";
      var head = h("header", null,
        h("div", null,
          h("h2", { text: fmtDate(s.date) + " " + s.time }),
          h("div", { class: "slot-meta" },
            h("span", { class: "tag " + s.type, text: s.type === "group" ? "Csoportos" : "Egyéni" }),
            LOC[s.location] || s.location,
            " · " + s.booked + " / " + s.capacity + " foglalt",
            s.past ? " · elmúlt" : "",
            h("br"),
            "Létrehozta: " + created,
            s.note ? " · " + s.note : null
          )
        ),
        h("div", { class: "slot-actions" },
          h("button", { class: "btn btn-small btn-danger", type: "button", "data-del-slot": s.id, onclick: function () { delSlot(s); }, text: "Időpont törlése" })
        )
      );
      var card = h("article", { class: "slot-card glass", "data-slot": s.id }, head);
      if (!books.length) {
        card.appendChild(h("p", { class: "empty-slot", text: (s.bookings || []).length ? "Nincs a szűrésnek megfelelő jelentkező." : "Még nincs jelentkező." }));
      } else {
        var t = h("table", { class: "table book-table" },
          h("thead", null, h("tr", null, ["Név", "Fiók", "Hol", "Mód", "E-mail", "Elérhetőség", "Jelentkezett", "Állapot", ""].map(function (x) { return h("th", { text: x }); }))));
        var tb = h("tbody");
        books.forEach(function (b) {
          tb.appendChild(h("tr", { "data-booking": b.id },
            h("td", { "data-label": "Név", text: b.name }),
            h("td", { "data-label": "Fiók", text: b.username || "vendég" }),
            h("td", { "data-label": "Hol", text: b.location === "online" ? "Online" : "Személyesen (otthonában)" }),
            h("td", { "data-label": "Mód", text: b.mode === "group" ? "Csoportban" : "Egyedül" }),
            emailCell(b.email, "E-mail"),
            h("td", { "data-label": "Elérhetőség", text: b.contact || "—" }),
            h("td", { "data-label": "Mikor", text: fmtWhen(b.created_at) }),
            h("td", { "data-label": "Állapot" }, statusButtons(s, b)),
            h("td", { "data-label": "" }, h("button", { class: "btn btn-small btn-danger", type: "button", "data-del-booking": b.id, onclick: function () { delBooking(b); }, text: "Törlés" }))
          ));
        });
        t.appendChild(tb);
        card.appendChild(h("div", { class: "table-wrap" }, t));
      }
      list.appendChild(card);
    });
  }

  function statusButtons(slot, b) {
    var box = h("div", { class: "status-actions" });
    STATUS_ORDER.forEach(function (st) {
      box.appendChild(h("button", {
        class: "btn btn-small" + (b.status === st ? " on" : ""),
        type: "button",
        "data-status": st,
        "data-booking": b.id,
        onclick: function () { setStatus(b, st); },
        text: STATUS_LABEL[st]
      }));
    });
    return box;
  }

  function setStatus(b, status) {
    if (b.status === status) return;
    api("PATCH", "/api/admin/bookings/" + b.id, { status: status }).then(function (r) {
      if (!r.ok) { toast(r.message || "Nem sikerült az állapotot menteni."); return; }
      toast("Állapot: " + STATUS_LABEL[status]);
      loadDash();
    });
  }
  function delSlot(s) {
    if (!confirm("Biztosan törlöd ezt az időpontot (" + fmtDate(s.date) + " " + s.time + ")? A hozzá tartozó foglalások is törlődnek.")) return;
    api("DELETE", "/api/slots/" + s.id).then(function (r) {
      toast(r.ok ? "Időpont törölve." : (r.message || "Hiba"));
      if (r.ok) loadDash();
    });
  }
  function delBooking(b) {
    if (!confirm("Törlöd " + b.name + " foglalását?")) return;
    api("DELETE", "/api/bookings/" + b.id).then(function (r) {
      toast(r.ok ? "Foglalás törölve." : (r.message || "Hiba"));
      if (r.ok) loadDash();
    });
  }

  document.querySelectorAll("input[name=fWhen]").forEach(function (r) {
    r.addEventListener("change", function () { S.when = r.value; renderList(); });
  });
  $("fStatus").addEventListener("change", function () { S.status = $("fStatus").value; renderList(); });
  $("fSearch").addEventListener("input", function () { S.q = $("fSearch").value.trim().toLowerCase(); renderList(); });

  $("sType").addEventListener("change", function () {
    var g = $("sType").value === "group"; $("capWrap").hidden = !g;
    if (g && $("sLoc").value === "both") $("sLoc").value = "online";
    Array.prototype.forEach.call($("sLoc").options, function (o) { if (o.value === "both") o.disabled = g; });
  });
  $("slotForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var msg = $("slotMsg"); msg.className = "form-msg inline"; msg.textContent = "";
    var type = $("sType").value;
    api("POST", "/api/slots", {
      date: $("sDate").value, time: $("sTime").value, type: type,
      capacity: type === "group" ? Number($("sCap").value) : 1,
      location: $("sLoc").value, note: $("sNote").value.trim()
    }).then(function (r) {
      if (!r.ok) { msg.textContent = r.message || "Nem sikerült."; return; }
      msg.className = "form-msg inline ok"; msg.textContent = "Létrehozva ✓";
      $("sNote").value = "";
      loadDash();
    });
  });

  function init() {
    renderAuth();
    if (!S.token) { showOnly("loginPanel"); return; }
    api("GET", "/api/me").then(function (r) {
      if (r.ok && r.user) {
        S.user = r.user; renderAuth();
        if (!r.user.isAdmin) { showForbidden(); return; }
        loadDash();
      } else {
        if (r._status === 401) setToken(null);
        S.user = null; renderAuth(); showOnly("loginPanel");
      }
    });
  }
  init();
})();
