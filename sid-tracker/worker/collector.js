/**
 * AIS collector.
 *
 * aisstream.io is free but WebSocket-only, and a Pages Function is a
 * request/response shape — it cannot hold a socket open. So this Worker runs on
 * a cron, opens the stream for a few seconds, keeps whatever it hears about one
 * MMSI, and drops it in KV. The Pages Function then just reads KV, which is
 * fast and costs nothing per page view.
 *
 * A tanker mid-ocean is out of range of every shore receiver, so plenty of runs
 * hear nothing at all. That is normal and not an error: the last known fix stays
 * in KV with its timestamp, and the page dead-reckons from it.
 *
 * Deploy:  cd worker && npx wrangler deploy
 * Secret:  npx wrangler secret put AISSTREAM_API_KEY
 */

const STREAM = "https://stream.aisstream.io/v0/stream";
const LISTEN_MS = 25_000;
const TRACK_MAX = 600;      // ~2 weeks of fixes at this cron rate
const TRACK_MIN_NM = 1.5;   // don't record a breadcrumb until she's actually moved

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(collect(env));
  },

  // Same job, on demand, so you can prove it works without waiting for the cron.
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/collect") return new Response("POST /collect", { status: 404 });
    const result = await collect(env);
    return Response.json(result);
  }
};

async function collect(env) {
  if (!env.AISSTREAM_API_KEY) return { ok: false, error: "AISSTREAM_API_KEY is not set" };
  const mmsi = String(env.MMSI || "636019496");

  let socket;
  try {
    const res = await fetch(STREAM, { headers: { Upgrade: "websocket" } });
    socket = res.webSocket;
    if (!socket) return { ok: false, error: `aisstream refused the upgrade (HTTP ${res.status})` };
  } catch (err) {
    return { ok: false, error: `could not reach aisstream: ${err.message}` };
  }

  socket.accept();
  socket.send(JSON.stringify({
    APIKey: env.AISSTREAM_API_KEY,
    BoundingBoxes: [[[-90, -180], [90, 180]]],
    FiltersShipMMSI: [mmsi],
    FilterMessageTypes: ["PositionReport", "ShipStaticData"]
  }));

  let position = null, statics = null, streamError = null;

  await new Promise(resolve => {
    const done = () => { clearTimeout(timer); try { socket.close(1000); } catch {} resolve(); };
    const timer = setTimeout(done, LISTEN_MS);

    socket.addEventListener("message", ev => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === "string" ? ev.data : new TextDecoder().decode(ev.data)); }
      catch { return; }

      if (msg.error) { streamError = msg.error; return done(); }
      const meta = msg.MetaData || {};
      if (String(meta.MMSI ?? meta.MMSI_String ?? "") !== mmsi) return;

      if (msg.MessageType === "PositionReport") {
        const r = msg.Message?.PositionReport || {};
        position = {
          lat: num(r.Latitude ?? meta.latitude),
          lon: num(r.Longitude ?? meta.longitude),
          sog: num(r.Sog),
          cog: num(r.Cog),
          heading: r.TrueHeading === 511 ? null : num(r.TrueHeading),
          navStatus: num(r.NavigationalStatus) ?? 15,
          timestamp: meta.time_utc ? new Date(meta.time_utc.replace(" +0000 UTC", "Z")).toISOString()
                                   : new Date().toISOString()
        };
        // A position is what we came for; the static message may never arrive.
        if (statics) done();
      }

      if (msg.MessageType === "ShipStaticData") {
        const s = msg.Message?.ShipStaticData || {};
        statics = {
          destination: (s.Destination || "").trim().replace(/\s+/g, " ") || null,
          draught: num(s.MaximumStaticDraught),
          eta: s.Eta ? `${pad(s.Eta.Month)}-${pad(s.Eta.Day)} ${pad(s.Eta.Hour)}:${pad(s.Eta.Minute)}` : null
        };
        if (position) done();
      }
    });

    socket.addEventListener("close", done);
    socket.addEventListener("error", () => { streamError = "socket error"; done(); });
  });

  if (streamError) return { ok: false, error: String(streamError) };
  if (!position || position.lat == null) {
    await env.AIS.put("collector:last-run", JSON.stringify({ at: new Date().toISOString(), heard: false }));
    return { ok: true, heard: false, note: "nothing heard this window — she is out of receiver range" };
  }

  const fix = { ...position, ...(statics || {}) };
  const previous = await readJSON(env.AIS, "position:latest");
  await env.AIS.put("position:latest", JSON.stringify(fix));

  // Keep the destination/draught from the last static message if this run
  // only heard a position report.
  if (previous && !statics) {
    fix.destination = fix.destination ?? previous.destination ?? null;
    fix.draught = fix.draught ?? previous.draught ?? null;
    await env.AIS.put("position:latest", JSON.stringify(fix));
  }

  const track = (await readJSON(env.AIS, "position:track")) || [];
  const last = track[track.length - 1];
  if (!last || nm(last, fix) >= TRACK_MIN_NM) {
    track.push({ lat: fix.lat, lon: fix.lon, t: fix.timestamp });
    if (track.length > TRACK_MAX) track.splice(0, track.length - TRACK_MAX);
    await env.AIS.put("position:track", JSON.stringify(track));
  }

  await env.AIS.put("collector:last-run", JSON.stringify({ at: new Date().toISOString(), heard: true }));
  return { ok: true, heard: true, fix, trackPoints: track.length };
}

const num = v => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pad = n => String(n ?? 0).padStart(2, "0");

async function readJSON(kv, key) {
  try { return await kv.get(key, "json"); } catch { return null; }
}

function nm(a, b) {
  const R = 3440.065, r = d => d * Math.PI / 180;
  const dLat = r(b.lat - a.lat), dLon = r(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
