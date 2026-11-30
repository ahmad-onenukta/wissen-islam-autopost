// NurWissen Engagement-Loop — laeuft in GitHub Actions (erreicht graph.instagram.com)
// 1. holt neue Kommentare + DMs  -> engage/inbox.json   (Claude liest, schreibt Antworten)
// 2. sendet Antworten aus         engage/outbox.json    (Claude schreibt, Action postet)
// 3. zieht Insights               -> engage/stats.json   (KPI-Report)
// 4. wendet Archiv-Befehle an und baut den Dashboard-State
import fs from "node:fs";

const HOST  = process.env.IG_API_HOST || "graph.instagram.com";
const VER   = process.env.IG_API_VERSION || "v23.0";
const USER  = process.env.IG_USER_ID || "me";
const TOKEN = process.env.IG_TOKEN;
const OWN   = (process.env.IG_USERNAME || "nurwissen_official").toLowerCase();
if (!TOKEN) { console.error("FEHLT: IG_TOKEN"); process.exit(1); }

// Kommentare aelter als das werden nur als gesehen markiert, nicht mehr vorgelegt.
// Ohne diese Grenze liefe beim ersten Lauf der gesamte Altbestand (mehrere
// hundert Kommentare) auf einmal in die Inbox.
const MAX_TAGE = Number(process.env.ENGAGE_MAX_TAGE || 7);
// So viele Beitraege werden je Lauf nach neuen Kommentaren durchsucht.
const MEDIEN_PRO_LAUF = Number(process.env.ENGAGE_MEDIEN || 12);

const api = async (path, params = {}, method = "GET", json = null) => {
  const url = new URL(`https://${HOST}/${VER}/${path}`);
  if (method === "GET") {
    url.search = new URLSearchParams({ ...params, access_token: TOKEN });
    const r = await fetch(url); const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(`${path}: ${JSON.stringify(j.error || j)}`);
    return j;
  }
  const opts = json
    ? { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(json) }
    : { method, body: new URLSearchParams({ ...params, access_token: TOKEN }) };
  const r = await fetch(url, opts); const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(`${path}: ${JSON.stringify(j.error || j)}`);
  return j;
};

const read  = (f, d) => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : d;
const write = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2) + "\n");
fs.mkdirSync("engage", { recursive: true });

const state  = read("engage/state.json",  { seen: [], last_run: null });
const inbox  = read("engage/inbox.json",  []);
const outbox = read("engage/outbox.json", []);
const seen   = new Set(state.seen);
const now    = new Date().toISOString();
const grenze = new Date(Date.now() - MAX_TAGE * 864e5);

// ---------- 2. OUTBOX senden (zuerst, damit Antworten raus sind) -----------
let sent = 0;
for (const o of outbox) {
  if (o.status !== "pending") continue;
  try {
    if (o.type === "comment_reply") {
      const r = await api(`${o.comment_id}/replies`, { message: o.text }, "POST");
      o.reply_id = r.id;
    } else if (o.type === "dm") {
      await api(`${USER}/messages`, {}, "POST", { recipient: { id: o.recipient_id }, message: { text: o.text } });
    } else if (o.type === "comment") {            // eigener Kommentar unter eigenem Reel (Pin-Kommentar)
      const r = await api(`${o.media_id}/comments`, { message: o.text }, "POST");
      o.comment_id = r.id;
    }
    o.status = "sent"; o.sent_at = now; sent++;
  } catch (e) { o.status = "error"; o.error = e.message; console.log("Outbox-Fehler:", e.message); }
  await new Promise(r => setTimeout(r, 1500));   // sanftes Tempo
}
console.log(`Outbox: ${sent} gesendet`);

// ---------- 1. INBOX: neue Kommentare ---------------------------------------
const media = (await api(`${USER}/media`, {
  fields: "id,caption,timestamp,permalink,media_type,comments_count,like_count", limit: 25 })).data || [];

let newComments = 0, zuAlt = 0;
let zaehlerSumme = 0, gelieferteSumme = 0;   // zum Erkennen fehlender Berechtigung
for (const m of media.slice(0, MEDIEN_PRO_LAUF)) {
  zaehlerSumme += m.comments_count || 0;
  if (!m.comments_count) continue;            // nichts zu holen, API-Aufruf gespart
  let comments = [];
  try {
    comments = (await api(`${m.id}/comments`, {
      fields: "id,text,username,timestamp,replies{id,text,username,timestamp}", limit: 50 })).data || [];
  } catch (e) {
    console.log(`Kommentare zu ${m.id} uebersprungen:`, String(e.message).slice(0, 180));
    continue;
  }
  gelieferteSumme += comments.length;
  for (const c of comments) {
    const all = [c, ...((c.replies && c.replies.data) || []).map(r => ({ ...r, parent_id: c.id }))];
    for (const x of all) {
      if (seen.has(x.id)) continue;
      seen.add(x.id);
      if ((x.username || "").toLowerCase() === OWN) continue;
      // Altbestand nicht nachtraeglich aufrollen: nur als gesehen vermerken.
      if (x.timestamp && new Date(x.timestamp) < grenze) { zuAlt++; continue; }
      inbox.push({ type: "comment", id: x.id, parent_id: x.parent_id || null, media_id: m.id,
        permalink: m.permalink, username: x.username, text: x.text, timestamp: x.timestamp,
        caption_start: (m.caption || "").slice(0, 80), status: "new" });
      newComments++;
    }
  }
}

// Die API liefert bei fehlender Kommentar-Berechtigung ein leeres data-Array
// statt einer Fehlermeldung. Ohne diesen Hinweis sieht der Lauf dann aus, als
// gaebe es einfach keine Kommentare.
if (zaehlerSumme > 0 && gelieferteSumme === 0) {
  console.log(`::warning::${zaehlerSumme} Kommentare laut Zaehler, aber keiner abrufbar.`
    + " Dem Token fehlt sehr wahrscheinlich instagram_business_manage_comments."
    + " Berechtigung in der Meta-App ergaenzen und IG_TOKEN neu erzeugen.");
}

// ---------- 1b. INBOX: neue DMs ---------------------------------------------
let newDMs = 0;
try {
  const convs = (await api(`${USER}/conversations`, { platform: "instagram",
    fields: "id,updated_time,participants,messages.limit(5){id,from,message,created_time}" })).data || [];
  for (const cv of convs) {
    for (const msg of (cv.messages && cv.messages.data) || []) {
      if (seen.has(msg.id)) continue;
      seen.add(msg.id);
      const from = msg.from || {};
      if ((from.username || "").toLowerCase() === OWN) continue;
      if (!msg.message) continue;
      if (msg.created_time && new Date(msg.created_time) < grenze) { zuAlt++; continue; }
      inbox.push({ type: "dm", id: msg.id, conversation_id: cv.id, recipient_id: from.id,
        username: from.username, text: msg.message, timestamp: msg.created_time, status: "new" });
      newDMs++;
    }
  }
} catch (e) { console.log("DM-Abfrage uebersprungen:", e.message); }
console.log(`Inbox: +${newComments} Kommentare, +${newDMs} DMs`
  + ` (Zaehler ${zaehlerSumme}, abrufbar ${gelieferteSumme}`
  + (zuAlt ? `, ${zuAlt} aelter als ${MAX_TAGE} Tage` : "") + ")");

// ---------- 3. STATS ----------------------------------------------------------
const stats = read("engage/stats.json", { history: [] });
try {
  const acc = await api(USER, { fields: "username,followers_count,follows_count,media_count" });
  const reels = [];
  for (const m of media) {
    let ins = {};
    try {
      const r = await api(`${m.id}/insights`, { metric: "views,reach,likes,comments,shares,saved,total_interactions" });
      for (const d of r.data || []) ins[d.name] = d.values?.[0]?.value ?? d.total_value?.value ?? null;
    } catch (e) { ins.error = e.message.slice(0, 120); }
    // Haltezeit getrennt abfragen. Ohne sie ist jede Aussage ueber Hooks
    // geraten: ein schwacher Hook und eine gedrosselte Reichweite sehen in
    // den Views gleich aus, in der Haltezeit nicht. Eigener Aufruf, damit ein
    // nicht unterstuetzter Metrikname die uebrigen Insights nicht mitreisst.
    try {
      const w = await api(`${m.id}/insights`, { metric: "ig_reels_avg_watch_time,ig_reels_video_view_total_time" });
      for (const d of w.data || []) ins[d.name] = d.values?.[0]?.value ?? d.total_value?.value ?? null;
    } catch (e) { ins.watch_error = String(e.message).slice(0, 140); }
    // Follower je Reel liefert die API nicht: "follows" und "profile_visits"
    // sind fuer Reels nicht unterstuetzt (geprueft 27.11., Fehler der Media
    // Insights API). Ersatz ist der taegliche Follower-Zuwachs aus
    // stats.history - tragfaehig, solange genau ein Reel pro Tag laeuft.
    reels.push({ id: m.id, permalink: m.permalink, posted: m.timestamp, caption: (m.caption || "").slice(0, 60), ...ins });
  }
  // Konto-Trichter. Ohne diese Zahlen ist die Frage "warum gehen wir nicht
  // viral" nicht beantwortbar: Reel-Insights zeigen Reichweite, aber nicht,
  // wie viele davon aufs Profil gehen und dort auf Folgen tippen. Genau
  // dazwischen liegt der Verlust (Stand 30.11.: 92 Reach je Follower).
  // Eigener Aufruf, damit ein nicht unterstuetzter Metrikname den Rest nicht
  // mitreisst - wie bei follows/profile_visits je Reel, die es nicht gibt.
  try {
    const t = await api(`${USER}/insights`, {
      metric: "reach,profile_views,accounts_engaged,total_interactions",
      metric_type: "total_value", period: "day" });
    const tag = {};
    for (const d of t.data || []) tag[d.name] = d.total_value?.value ?? d.values?.[0]?.value ?? null;
    stats.konto_tag = { ...tag, at: now };
    stats.trichter = (stats.trichter || []).concat([{ at: now, followers: acc.followers_count, ...tag }]).slice(-200);
  } catch (e) { console.log("Konto-Insights uebersprungen:", String(e.message).slice(0, 180)); }
  stats.account = { ...acc, at: now };
  stats.reels = reels;
  stats.history.push({ at: now, followers: acc.followers_count, views_total: reels.reduce((s, r) => s + (r.views || 0), 0) });
  stats.history = stats.history.slice(-500);
} catch (e) { console.log("Stats-Fehler:", e.message); }

// ---------- speichern --------------------------------------------------------
state.seen = [...seen].slice(-5000);
state.last_run = now;
write("engage/state.json", state);
write("engage/inbox.json", inbox.filter(i => i.status !== "done").slice(-300));
write("engage/outbox.json", outbox.filter(o => o.status === "pending" || (o.sent_at && o.sent_at > new Date(Date.now() - 7 * 864e5).toISOString())));
write("engage/stats.json", stats);
console.log("Follower:", stats.account?.followers_count, "| Reels:", stats.reels?.length,
  "| Profilaufrufe heute:", stats.konto_tag?.profile_views ?? "-");

// ---------- Archiv-Befehle anwenden ------------------------------------------
// "archive"/"unarchive" aus dem Dashboard. Die Liste liegt in engage/, weil dieser
// Ordner vom Engagement-Workflow committet wird.
try {
  const cmds = read("dashboard/commands.json", []);
  if (Array.isArray(cmds) && cmds.length) {
    const archiv = read("engage/archive.json", {});
    let geaendert = false;
    for (const c of cmds) {
      if (c.op !== "archive" && c.op !== "unarchive") continue;
      const key = `${c.brand || "nurwissen"}/${c.id}`;
      if (c.op === "archive" && !archiv[key]) { archiv[key] = { at: c.at || now, grund: (c.grund || "").slice(0, 200) }; geaendert = true; }
      if (c.op === "unarchive" && archiv[key]) { delete archiv[key]; geaendert = true; }
    }
    if (geaendert) { write("engage/archive.json", archiv); console.log("Archiv aktualisiert:", Object.keys(archiv).length, "Scripts"); }
  }
} catch (e) { console.log("Archiv-Befehle uebersprungen:", e.message); }

// ---------- Dashboard-State mitschreiben -------------------------------------
// engage.yml committet den Ordner engage/ alle 30 min -> engage/dashboard.json ist
// die autonome Datenquelle des Dashboards (kein eigener dashboard.yml-Workflow noetig).
try { await import("./dashboard.mjs"); } catch (e) { console.log("Dashboard-State-Fehler:", e.message); }
