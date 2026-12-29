/* YCFA admin panel. Talks to the league's bot through a hidden Discord channel; see webpanel.py for how and why. */
(() => {
  "use strict";
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const KEY = "ycfa-admin";
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  const API = local ? "/api/v10/webhooks" : "https://discord.com/api/v10/webhooks";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const TABS = [["games", "Games"], ["schedule", "Schedule"], ["playoffs", "Playoffs"], ["awards", "Awards"],
    ["lb", "Linebackers"], ["season", "Season"], ["log", "History"]];

  let auth = null, S = null, tab = "games", open = null, lines = [], edit = null, week = 0, awardSeason = 0, busy = false;
  const store = {
    get() { try { return localStorage.getItem(KEY); } catch { return null; } },
    set(v) { try { v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY); } catch { /* private mode */ } },
  };

  // ------------------------------------------------------------ talking to the bot
  const b64 = (bytes) => { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
  const unb64 = (t) => Uint8Array.from(atob(t.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

  async function http(method, path, body) {
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${API}/${auth.hook}/${auth.token}${path}`, {
        method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined,
        referrerPolicy: "no-referrer", cache: "no-store" });
      if (r.status === 429) { const j = await r.json().catch(() => ({})); await sleep((j.retry_after || 1) * 1000 + 100); continue; }
      return r;
    }
    throw new Error("Discord is busy. Wait a minute and try again.");
  }

  async function raw(a, d) {
    const enc = new TextEncoder();
    const body = b64(enc.encode(JSON.stringify({ a, d, t: Date.now() / 1000, n: b64(crypto.getRandomValues(new Uint8Array(12))) })));
    const key = await crypto.subtle.importKey("raw", enc.encode(auth.key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${auth.sid}.${body}`)));
    const text = `${auth.sid}.${body}.${[...mac].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
    if (text.length > 5900) throw new Error("That's too much text to send at once.");
    const embeds = [];
    for (let i = 0; i < text.length; i += 4000) embeds.push({ description: text.slice(i, i + 4000) });
    const sent = await http("POST", "?wait=true", { embeds });
    if (sent.status === 401 || sent.status === 404) throw Object.assign(new Error("This link was replaced by a newer one."), { login: true });
    if (!sent.ok) throw new Error("Couldn't reach Discord. Try again.");
    const id = (await sent.json()).id, stop = Date.now() + 40000;
    try {
      for (let wait = 800; Date.now() < stop; wait = Math.min(2500, wait + 300)) {
        await sleep(wait);
        const r = await http("GET", `/messages/${id}`);
        if (!r.ok) continue;
        const e = (await r.json()).embeds || [], m = /^reply (\S+) (\d+) (\d+)$/.exec(e[0]?.title || "");
        if (m) return { id: m[1], total: +m[3], text: e.map((x) => x.description || "").join("") };
      }
    } finally { http("DELETE", `/messages/${id}`).catch(() => {}); }
    throw new Error("The bot didn't answer. It may be offline. Refresh the page to see whether the change was saved.");
  }

  async function unpack(text) {
    const stream = new Blob([unb64(text)]).stream().pipeThrough(new DecompressionStream("deflate"));
    return JSON.parse(await new Response(stream).text());
  }

  async function call(a, d = {}) {
    const first = await raw(a, d);
    let text = first.text;
    for (let i = 1; i < first.total; i++) text += (await raw("more", { id: first.id, i })).text;
    const out = await unpack(text);
    if (!out.ok) throw Object.assign(new Error(out.error), { login: out.login });
    if (out.state) S = out.state;
    return out;
  }

  /** Run one change: greys the page out, shows the result, redraws. Returns true when it worked. */
  async function act(a, d) {
    if (busy) return false;
    busy = true; document.body.classList.add("busy"); toast("Saving…", false, true);
    try {
      const out = await call(a, d);
      if (out.lines) { open = out.game; lines = out.lines; }
      toast(out.note ? `${out.note}. The website updates in a minute or two.` : "Done.");
      return true;
    } catch (e) {
      if (e.login) signedOut(e.message); else toast(e.message, true);
      return false;
    } finally { busy = false; document.body.classList.remove("busy"); }
  }

  let toastT;
  function toast(msg, err = false, stay = false) {
    const t = $("#toast"); t.textContent = msg; t.className = err ? "on err" : "on";
    clearTimeout(toastT); if (!stay) toastT = setTimeout(() => { t.className = ""; }, err ? 9000 : 5000);
  }

  // ------------------------------------------------------------ pieces
  const opts = (list, sel, blank) => (blank != null ? `<option value="">${esc(blank)}</option>` : "") +
    list.map((x) => { const [v, l] = Array.isArray(x) ? x : [x, x]; return `<option value="${esc(v)}"${String(v) === String(sel) ? " selected" : ""}>${esc(l)}</option>`; }).join("");
  const field = (label, name, val = "", extra = "") => `<label>${label}<input name="${name}" value="${esc(val)}" autocomplete="off" ${extra}></label>`;
  const num = (label, name, val = "", extra = "") => `<label class="num">${label}<input name="${name}" value="${esc(val ?? "")}" type="number" inputmode="numeric" min="0" max="999" ${extra}></label>`;
  const pick = (label, name, list, sel, blank) => `<label>${label}<select name="${name}">${opts(list, sel, blank)}</select></label>`;
  const player = (label = "Roblox name", val = "") => field(label, "player", val, 'list="players" required maxlength="40"');
  const form = (id, inner) => `<form class="card" data-form="${id}">${inner}</form>`;
  const wk = (w) => +String(w || "").replace(/\D/g, "") || "";
  const G = (row) => ({ id: row[0], week: row[1], home: row[2], away: row[3], hs: row[4], as: row[5], status: row[6], ff: row[7], n: row[8] });
  const games = () => S.games.map(G);
  const nowWeek = () => { const w = games().filter((g) => g.status !== "cancelled").map((g) => wk(g.week) || 0); return S.week_pinned ? S.week : Math.min(30, Math.max(1, ...w)); };

  const VIEWS = {
    games() {
      if (open === "new") return `<div class="head"><h1>Add a game</h1><button class="btn" data-do="back">Back to games</button></div>${gameForm(null)}`;
      const g = games().find((x) => x.id === open);
      if (g) return gameView(g);
      const list = games().sort((a, b) => (wk(b.week) || 0) - (wk(a.week) || 0) || b.id - a.id);
      return `<div class="head"><h1>Season ${S.season} games</h1><button class="btn main" data-do="new">Add a game</button></div>
        <p class="hint">Pick a game to fix its score or player stats, or to void it.</p>
        <div class="card"><label>Find a game<input id="find" type="search" placeholder="Team or week" autocomplete="off"></label>
        ${list.length ? `<ul class="list games">${list.map((x) => `<li data-find="${esc(`${x.home} ${x.away} ${x.week}`.toLowerCase())}">
          <button class="game" data-do="open" data-id="${x.id}"><span><b>${esc(x.home || "?")} ${x.hs ?? "–"}, ${esc(x.away || "?")} ${x.as ?? "–"}</b></span>
          <span class="tag ${x.status === "cancelled" ? "void" : x.status === "open" ? "open" : ""}">${esc(x.week || "No week")}${x.ff ? ", forfeit" : `, ${x.n} stat line${x.n === 1 ? "" : "s"}`}${x.status === "cancelled" ? ", voided" : x.status === "open" ? ", not posted" : ""}</span></button></li>`).join("")}</ul>` : `<p class="empty">No games this season yet.</p>`}</div>
        ${form("forfeit", `<h2>Record a forfeit</h2><p class="hint">Counts as a 21-0 win.</p><div class="row">${pick("Winner", "winner", S.teams, "", "Pick a team")}${pick("Team that forfeited", "loser", S.teams, "", "Pick a team")}${num("Week", "week", nowWeek(), 'required min="1" max="30"')}<button class="btn">Save forfeit</button></div>`)}`;
    },
    schedule() {
      week = week || nowWeek();
      const ms = S.schedule[week] || [], byes = S.byes[week] || [];
      const weeks = [...new Set([...Object.keys(S.schedule), ...Object.keys(S.byes)].map(Number))].sort((a, b) => a - b);
      return `<h1>Schedule</h1><div class="card"><label>Week<select id="week">${opts(Array.from({ length: 30 }, (_, i) => [i + 1, `Week ${i + 1}${weeks.includes(i + 1) ? " (saved)" : ""}`]), week)}</select></label></div>
        ${form("schedule", `<h2>Week ${week}</h2><label>Games, one per line: Away @ Home<textarea name="games" placeholder="Alabama @ Georgia&#10;Michigan @ Ohio State">${esc(ms.map(([h, a]) => `${a} @ ${h}`).join("\n"))}</textarea></label>
        ${field("Teams on bye, separated by commas", "byes", byes.join(", "))}
        <p class="hint">Saving replaces everything in Week ${week}. If game threads are set up in Discord, the bot may open them.</p><div><button class="btn main">Save Week ${week}</button></div>`)}`;
    },
    playoffs() {
      const b = S.playoffs, seeds = b?.seeds || {};
      const rounds = b ? b.rounds.map((r) => `<section class="card"><h2>${esc(r.name)}</h2><ul class="list">${r.games.map((s) => {
        const t = s.top, o = s.bottom;
        if (!t.team || !o.team) return `<li class="hint">${esc(t.team || "Winner to come")} vs ${esc(o.team || "winner to come")}</li>`;
        if (s.winner) return `<li><span><b>${esc(s.winner)}</b> won: ${esc(t.team)} ${t.score ?? ""}, ${esc(o.team)} ${o.score ?? ""}</span>${s.hand ? `<button class="btn small" data-do="undo" data-slot="${s.slot}">Undo</button>` : `<span class="tag">From game #${s.game_id}</span>`}</li>`;
        return `<li><form class="row grow" data-form="result" data-slot="${s.slot}">${num(esc(t.team), "top", "", "required")}${num(esc(o.team), "bottom", "", "required")}<button class="btn main">Save result</button></form></li>`;
      }).join("")}</ul></section>`).join("") : `<p class="hint">No bracket yet. Pick the 12 seeds to make one.</p>`;
      return `<h1>Season ${S.season} playoffs</h1>${b ? `<p class="hint">Games posted with stats fill in by themselves. Enter a score here only for a game with no stats.</p>` : ""}${rounds}
        ${form("seeds", `<h2>Seeds</h2>${b ? `<p class="warn">Changing a seed clears the results entered by hand.</p>` : ""}<div class="seeds">${Array.from({ length: 12 }, (_, i) => pick(`Seed ${i + 1}`, `s${i + 1}`, S.teams, seeds[i + 1], "Pick a team")).join("")}</div>
        <div class="row"><button class="btn main">Save seeds</button>${b ? `<button type="button" class="btn bad" data-do="clearbracket">Remove the bracket</button>` : ""}</div>`)}`;
    },
    awards() {
      awardSeason = awardSeason || (S.awards[S.season] ? S.season : Math.max(1, ...Object.keys(S.awards).map(Number)));
      const rows = S.awards[awardSeason] || [];
      return `<h1>Awards</h1><div class="card"><label>Season<select id="awardseason">${opts(Array.from({ length: S.season }, (_, i) => [i + 1, `Season ${i + 1}`]), awardSeason)}</select></label>
        ${rows.length ? `<ul class="list">${rows.map((r) => `<li><span class="grow"><b>${esc(r.award)}</b><br>${esc(r.player)}</span><button class="btn small" data-do="unaward" data-award="${esc(r.award)}">Remove</button></li>`).join("")}</ul>` : `<p class="empty">No Season ${awardSeason} winners yet.</p>`}</div>
        ${form("award", `<h2>Give an award</h2><div class="row">${pick("Award", "award", S.award_names, "")}${player("Winner's Roblox name")}<button class="btn main">Save winner</button></div><p class="hint">Giving an award again replaces its winner.</p>`)}`;
    },
    lb() {
      return `<h1>Linebackers</h1><p class="hint">The game lists linebackers under Secondary. Players added here show on the Linebackers stats page instead.</p>
        ${form("lb", `<div class="row">${player()}<button class="btn main">Add linebacker</button></div>`)}
        <div class="card">${S.linebackers.length ? `<ul class="list">${S.linebackers.map((n) => `<li><b>${esc(n)}</b><button class="btn small" data-do="unlb" data-player="${esc(n)}">Remove</button></li>`).join("")}</ul>` : `<p class="empty">No linebackers added yet.</p>`}</div>`;
    },
    season() {
      const n = S.season + 1;
      return `<h1>Season ${S.season}</h1>
        ${form("week", `<h2>Current week</h2><p>It's Week ${S.week}. ${S.week_pinned ? "You set this yourself." : "It counts up every 7 days."}</p><div class="row">${num("Set to week", "week", "", 'required min="1" max="30"')}<button class="btn main">Set week</button>${S.week_pinned ? `<button type="button" class="btn" data-do="autoweek">Count by itself</button>` : ""}</div>`)}
        ${form("newseason", `<h2>Start Season ${n}</h2><p>Standings, leaders and the schedule start empty at Week 1. Season ${S.season}'s games, stats, bracket and awards are kept.</p><p class="warn">This can't be undone from the panel. Finish the Season ${S.season} playoffs first.</p>
        <div class="row">${field(`Type SEASON ${n} to confirm`, "confirm", "", "required")}<button class="btn bad">Start Season ${n}</button></div>`)}`;
    },
    log() {
      return `<h1>History</h1><p class="hint">The last 40 changes made in this panel.</p><div class="card">${S.log.length ? `<ul class="list">${S.log.map((r) => `<li><span class="grow">${esc(r.what)}</span><span class="tag">${esc(r.who)}, ${esc(new Date(r.t * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }))}</span></li>`).join("")}</ul>` : `<p class="empty">No changes yet.</p>`}</div>`;
    },
  };

  const gameForm = (g) => form("game", `<h2>${g ? "Teams, score and week" : "New game"}</h2><div class="row">${pick("Home team", "home", S.teams, g?.home, "Pick a team")}${num("Home score", "hs", g?.hs, "required")}</div>
    <div class="row">${pick("Away team", "away", S.teams, g?.away, "Pick a team")}${num("Away score", "as", g?.as, "required")}</div>
    <div class="row">${num("Week", "week", g ? wk(g.week) : nowWeek(), 'required min="1" max="30"')}<button class="btn main">${g ? "Save changes" : "Create game"}</button></div>
    ${g ? "" : `<p class="hint">Next you can add player stats, then post it.</p>`}`);

  function gameView(g) {
    const dead = g.status === "cancelled", t = S.tabs.find((x) => x.key === (edit?.cat || "QB"));
    const text = (l) => { const tb = S.tabs.find((x) => x.key === l.cat); return (tb ? tb.fields.filter(([f]) => l.s[f]).map(([f, h]) => `${l.s[f]} ${h}`) : Object.entries(l.s).map(([f, v]) => `${v} ${f}`)).join(", "); };
    return `<div class="head"><h1>${esc(g.home || "?")} ${g.hs ?? "–"}, ${esc(g.away || "?")} ${g.as ?? "–"}</h1><button class="btn" data-do="back">Back to games</button></div>
      <p class="hint">Game #${g.id}, ${esc(g.week || "no week")}. ${dead ? "Voided: it doesn't count anywhere." : g.status === "open" ? "Not posted yet: it isn't on the website." : "Posted: it's on the website."}</p>
      <div class="row">${dead ? `<button class="btn main" data-do="restore">Restore game</button>` : `${g.status === "open" ? `<button class="btn main" data-do="post">Post to the website</button>` : ""}<button class="btn bad" data-do="void">Void game</button>`}</div>
      ${dead ? "" : gameForm(g)}
      <section class="card"><h2>Player stats</h2>${lines.length ? `<ul class="list">${lines.map((l, i) => `<li><span class="grow"><b>${esc(l.player)}</b> <span class="tag">${esc(S.tabs.find((x) => x.key === l.cat)?.label || l.cat)}${l.team ? `, ${esc(l.team)}` : ""}</span><br><span class="stats">${esc(text(l))}</span></span>
        ${dead ? "" : `<span>${S.tabs.some((x) => x.key === l.cat) ? `<button class="btn small" data-do="editline" data-i="${i}" aria-label="Edit ${esc(l.player)}">Edit</button> ` : ""}<button class="btn small" data-do="rmline" data-i="${i}" aria-label="Remove ${esc(l.player)}">Remove</button></span>`}</li>`).join("")}</ul>` : `<p class="empty">No player stats on this game.</p>`}</section>
      ${dead ? "" : form("line", `<h2>${edit?.player ? `Edit ${esc(edit.player)}` : "Add a player's stats"}</h2>
        <div class="row">${edit?.player ? `<input type="hidden" name="player" value="${esc(edit.player)}"><input type="hidden" name="cat" value="${t.key}">` : `${player()}<label>Stats tab<select name="cat" id="cat">${opts(S.tabs.map((x) => [x.key, x.label]), t.key)}</select></label>`}
        ${pick("Team", "team", [g.home, g.away].filter(Boolean), edit?.team, "Use their Discord role")}</div>
        <div class="grid">${t.fields.map(([f, h, full]) => `<label title="${esc(full)}">${esc(h)}<input name="s_${f}" type="number" inputmode="numeric" max="9999" value="${esc(edit?.s?.[f] || "")}" placeholder="0" aria-label="${esc(full)}"></label>`).join("")}</div>
        <div class="row"><button class="btn main">Save stats</button>${edit?.player ? `<button type="button" class="btn" data-do="canceledit">Cancel</button>` : ""}</div>`)}`;
  }

  // ------------------------------------------------------------ drawing
  function draw(top = false) {
    $("#who").innerHTML = `<span>${esc(S.me)}, signed in until ${esc(new Date(S.exp * 1000).toLocaleDateString([], { month: "short", day: "numeric" }))}</span><button data-do="signout">Sign out</button>`;
    $("#tabs").innerHTML = TABS.map(([k, l]) => `<button data-tab="${k}"${k === tab ? ' aria-current="page"' : ""}>${l}</button>`).join("");
    $("#players").innerHTML = S.players.map((p) => `<option value="${esc(p)}"></option>`).join("");
    $("#main").innerHTML = VIEWS[tab]();
    if (top) scrollTo(0, 0);
  }
  function signedOut(msg) {
    auth = null; S = null; store.set(null);
    $("#who").innerHTML = ""; $("#tabs").innerHTML = ""; $("#toast").className = "";
    $("#main").innerHTML = `<section class="card"><h1>Sign in from Discord</h1>${msg ? `<p class="warn">${esc(msg)}</p>` : ""}
      <p>In the YCFA Discord server, type <b>/admin website</b>. The bot sends you a private link that opens this page signed in.</p><p class="hint">Only the league owner can get a link.</p></section>`;
  }
  async function load() {
    $("#main").innerHTML = `<p class="empty">Connecting to the bot…</p>`;
    try { await call("state"); draw(true); }
    catch (e) {
      if (e.login) return signedOut(e.message);
      $("#main").innerHTML = `<section class="card"><h1>Can't connect</h1><p>${esc(e.message)}</p><div><button class="btn main" data-do="reload">Try again</button></div></section>`;
    }
  }

  // ------------------------------------------------------------ clicks and forms
  const DO = {
    new() { open = "new"; draw(true); },
    back() { open = null; edit = null; lines = []; draw(true); },
    async open(b) { edit = null; if (await quiet("game.open", { game: +b.dataset.id })) draw(true); },
    editline(b) { edit = lines[+b.dataset.i]; draw(); $('[data-form="line"]').scrollIntoView({ block: "center" }); $('[data-form="line"] .grid input').focus(); },
    canceledit() { edit = null; draw(); },
    async rmline(b) { const l = lines[+b.dataset.i]; if (confirm(`Remove ${l.player}'s stats from this game?`) && await act("line.remove", { game: open, player: l.player, cat: l.cat })) { edit = null; draw(); } },
    async post() { if (await act("game.post", { game: open })) draw(); },
    async void() { if (confirm("Void this game? Its result and stats stop counting everywhere. You can restore it later.") && await act("game.void", { game: open })) draw(true); },
    async restore() { if (await act("game.restore", { game: open })) draw(true); },
    async undo(b) { if (confirm("Undo this result? Later results that depend on it are removed too, so you would enter those again.") && await act("playoffs.result", { slot: b.dataset.slot, undo: true })) draw(); },
    async clearbracket() { if (confirm("Remove the whole bracket and its results? You would have to enter the seeds again.") && await act("playoffs.clear", {})) draw(true); },
    async unaward(b) { if (confirm(`Remove ${b.dataset.award}?`) && await act("award.remove", { season: awardSeason, award: b.dataset.award })) draw(); },
    async unlb(b) { if (await act("lb.set", { player: b.dataset.player, on: false })) draw(); },
    async autoweek() { if (await act("season.week", { week: 0 })) draw(); },
    async signout() { if (!busy) { try { await call("signout"); } catch { /* the link is forgotten here either way */ } signedOut("You're signed out."); } },
    reload() { load(); },
  };
  async function quiet(a, d) {  // reading, not changing: no "saved" message
    if (busy) return false;
    busy = true; document.body.classList.add("busy");
    try { const o = await call(a, d); open = o.game; lines = o.lines; return true; }
    catch (e) { if (e.login) signedOut(e.message); else toast(e.message, true); return false; }
    finally { busy = false; document.body.classList.remove("busy"); }
  }
  const FORMS = {
    game: (f) => act("game.save", { ...(open !== "new" ? { game: open } : {}), home: f.home, away: f.away, hs: f.hs, as: f.as, week: f.week }),
    forfeit: (f) => confirm(`Record a forfeit win for ${f.winner || "?"} over ${f.loser || "?"} in Week ${f.week}?`) && act("game.forfeit", f),
    line: async (f) => {
      const s = {}; for (const [k, v] of Object.entries(f)) if (k.startsWith("s_") && v !== "") s[k.slice(2)] = v;
      const ok = await act("line.save", { game: open, player: f.player, cat: f.cat, team: f.team, s });
      if (ok) edit = { cat: f.cat };
      return ok;
    },
    schedule: (f) => act("schedule.save", { week, games: f.games, byes: f.byes }),
    seeds: (f) => act("playoffs.seeds", { seeds: Array.from({ length: 12 }, (_, i) => f[`s${i + 1}`]) }),
    result: (f, el) => act("playoffs.result", { slot: el.dataset.slot, top: f.top, bottom: f.bottom }),
    award: (f) => act("award.give", { season: awardSeason, award: f.award, player: f.player }),
    lb: (f) => act("lb.set", { player: f.player, on: true }),
    week: (f) => act("season.week", { week: f.week }),
    newseason: (f) => act("season.new", { confirm: f.confirm }),
  };
  document.addEventListener("click", (e) => {
    const t = e.target.closest("[data-tab]");
    if (t && !busy) { tab = t.dataset.tab; open = null; edit = null; lines = []; return draw(true); }
    const b = e.target.closest("[data-do]");
    if (b) DO[b.dataset.do]?.(b);
  });
  document.addEventListener("submit", async (e) => {
    e.preventDefault();
    const el = e.target;
    if (await FORMS[el.dataset.form]?.(Object.fromEntries(new FormData(el)), el)) draw();
  });
  document.addEventListener("change", (e) => {
    if (e.target.id === "week") { week = +e.target.value; draw(); }
    if (e.target.id === "awardseason") { awardSeason = +e.target.value; draw(); }
    if (e.target.id === "cat") {
      const f = e.target.form, name = f.player.value, team = f.team.value;
      edit = { cat: e.target.value, team }; draw(); $('[data-form="line"]').player.value = name; $("#cat").focus();
    }
  });
  document.addEventListener("input", (e) => {
    if (e.target.id === "find") { const q = e.target.value.trim().toLowerCase(); document.querySelectorAll("[data-find]").forEach((li) => { li.hidden = !li.dataset.find.includes(q); }); }
  });
  function start() {
    const hash = location.hash.slice(1);
    if (hash) { history.replaceState(null, "", location.pathname); if (hash.split(".").length >= 4) store.set(hash); }
    const p = (store.get() || (hash.split(".").length >= 4 ? hash : "")).split(".");
    if (p.length !== 4) return signedOut("");
    auth = { hook: p[0], token: p[1], sid: p[2], key: p[3] };
    load();
  }
  addEventListener("hashchange", start);
  start();
})();
