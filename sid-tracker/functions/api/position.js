/**
 * GET /api/position
 *
 * Serves whatever the collector Worker last heard, plus the weather where she
 * is. Everything is best-effort: a missing KV binding, a silent AIS feed or a
 * sulking weather API each degrade to a smaller answer rather than a 500,
 * because the page can dead-reckon from an old fix but not from an error.
 *
 * Response:
 *   { ok, source, position: { lat, lon, sog, cog, heading, navStatus,
 *                             destination, draught, timestamp },
 *     track: [{ lat, lon, t }], weather: { ... }, fetchedAt }
 */

const EDGE_TTL = 120;      // seconds a response is reused at the edge
const TRACK_DAYS = 21;

export async function onRequestGet(context) {
  const { env, request } = context;

  const cache = caches.default;
  const key = new Request(new URL(request.url).origin + "/api/position", { method: "GET" });
  const hit = await cache.match(key);
  if (hit) return hit;

  const body = await build(env);
  const res = Response.json(body, {
    headers: {
      "cache-control": `public, max-age=30, s-maxage=${EDGE_TTL}`,
      "access-control-allow-origin": "*"
    }
  });
  context.waitUntil(cache.put(key, res.clone()));
  return res;
}

async function build(env) {
  const fix = await readFix(env);
  if (!fix) {
    return {
      ok: false,
      source: "none",
      error: "No AIS fix stored yet. Check the collector Worker's KV binding and its API key.",
      fetchedAt: new Date().toISOString()
    };
  }

  const cutoff = Date.now() - TRACK_DAYS * 864e5;
  const track = ((await readJSON(env, "position:track")) || [])
    .filter(p => !p.t || Date.parse(p.t) > cutoff);

  return {
    ok: true,
    source: fix.source || "aisstream.io",
    position: {
      lat: fix.lat, lon: fix.lon,
      sog: fix.sog ?? 0, cog: fix.cog ?? 0,
      heading: fix.heading ?? null,
      navStatus: fix.navStatus ?? 15,
      destination: fix.destination ?? null,
      draught: fix.draught ?? null,
      timestamp: fix.timestamp
    },
    track,
    weather: await weather(fix.lat, fix.lon),
    fetchedAt: new Date().toISOString()
  };
}

/* Where the fix comes from, in order of preference. */
async function readFix(env) {
  const stored = await readJSON(env, "position:latest");
  if (stored && typeof stored.lat === "number") return stored;

  // Optional paid fallback. Set DATALASTIC_API_KEY to switch it on. The shape
  // below follows their published vessel_pro response; verify it against a real
  // call before relying on it.
  if (env.DATALASTIC_API_KEY) {
    try {
      const url = `https://api.datalastic.com/api/v0/vessel_pro?api-key=${env.DATALASTIC_API_KEY}&imo=${env.IMO || "9852145"}`;
      const r = await fetch(url, { cf: { cacheTtl: 120 } });
      if (r.ok) {
        const d = (await r.json())?.data;
        if (d && typeof d.lat === "number") return {
          lat: d.lat, lon: d.lon, sog: d.speed, cog: d.course, heading: d.heading ?? null,
          navStatus: d.navigation_status_code ?? 15, destination: d.destination ?? null,
          draught: d.draught ?? null, timestamp: d.last_position_UTC || new Date().toISOString(),
          source: "datalastic"
        };
      }
    } catch { /* fall through to "no fix" */ }
  }
  return null;
}

async function readJSON(env, key) {
  if (!env.AIS) return null;
  try { return await env.AIS.get(key, "json"); } catch { return null; }
}

/**
 * Open-Meteo needs no key and no account. Two endpoints: the ordinary forecast
 * for wind and air, the marine one for the sea. Either may be missing over
 * water the marine model doesn't cover, so both are optional.
 */
async function weather(lat, lon) {
  const q = `latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}`;
  const opts = { cf: { cacheTtl: 900, cacheEverything: true } };

  const [air, sea] = await Promise.all([
    grab(`https://api.open-meteo.com/v1/forecast?${q}&current=wind_speed_10m,wind_direction_10m,temperature_2m&wind_speed_unit=kn`, opts),
    grab(`https://marine-api.open-meteo.com/v1/marine?${q}&current=wave_height,wave_period,sea_surface_temperature`, opts)
  ]);

  if (!air && !sea) return null;
  return {
    windSpeed:     air?.current?.wind_speed_10m ?? null,
    windDirection: air?.current?.wind_direction_10m ?? null,
    airTemp:       air?.current?.temperature_2m ?? null,
    waveHeight:    sea?.current?.wave_height ?? null,
    wavePeriod:    sea?.current?.wave_period ?? null,
    seaTemp:       sea?.current?.sea_surface_temperature ?? null
  };
}

async function grab(url, opts) {
  try {
    const r = await fetch(url, opts);
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
