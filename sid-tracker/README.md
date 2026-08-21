# Where The Hell Is Sid

A live tracker for one merchant mariner, by way of the ship he is standing on.

**Target:** MT *YUKON* — IMO 9852145, MMSI 636019496, call sign D5UU3. An LPG
tanker (medium gas carrier, fully refrigerated), Liberian flag, built 2020 at
Hyundai Mipo in Ulsan, 179.87 m by 28.4 m, 25,167 GT / 28,627 DWT, managed by
Eastern Pacific Shipping.

The page answers one question in very large letters, then backs it up: a
pan-and-zoom chart, bridge telemetry, the weather where he actually is, his
ship's time and watch rota, whether he plausibly has signal, and how far he is
from you.

## What's here

```
public/index.html          the whole site — one self-contained file
public/assets/             finer coastline, fetched only when you zoom in
functions/api/position.js  Pages Function: serves the last fix + weather
worker/collector.js        cron Worker: aisstream.io -> KV
src/index.template.html    the source the page is built from
scripts/                   coastline projection + build
```

`public/index.html` is committed and needs no build step to deploy. Rebuild it
only after editing `src/index.template.html`:

```sh
npm install
npm run coastline   # re-project Natural Earth (only if you change resolutions)
npm run build       # inline the coastline -> public/index.html
```

## How the position actually gets there

AIS is broadcast by the ship and picked up by shore stations and satellites.
The free feed, [aisstream.io](https://aisstream.io), is WebSocket-only — and a
Pages Function is request/response, so it can't sit and hold a socket open.
Hence two pieces:

1. **`worker/collector.js`** runs on a 10-minute cron, opens the stream for 25
   seconds, keeps anything about MMSI 636019496, and writes it to KV.
2. **`functions/api/position.js`** reads KV, adds the forecast at those exact
   coordinates from [Open-Meteo](https://open-meteo.com) (no key, no account),
   and caches the result at the edge for two minutes.

The page polls `/api/position` every two minutes. **Between fixes it dead
reckons** — advances the last known position along its course and speed, the
same arithmetic a mate does on a paper chart when the electronics are out — and
labels it `DR ESTIMATE` so you know you're looking at a calculation. After six
hours it stops pretending and shows the last real fix.

**Long silences are normal.** A tanker in the middle of the Atlantic is out of
range of every terrestrial receiver on earth. Hours with no fix mean he is
offshore, not that anything is wrong. The "Can I text him?" panel reads exactly
this signal: a fresh fix means shore is close, which usually means bars.

Until a feed is wired up, the page runs on a seeded last-known position and says
so plainly in the header (`DEMO — NO FEED`).

## Deploying it free on Cloudflare

Everything below sits inside Cloudflare's free tier.

### 1. KV namespace

```sh
cd worker
npx wrangler kv namespace create SID_AIS
```

Paste the returned id into `worker/wrangler.toml` under `[[kv_namespaces]]`.

### 2. The collector Worker

Get a free API key from <https://aisstream.io>, then:

```sh
npx wrangler secret put AISSTREAM_API_KEY
npx wrangler deploy
```

Check it without waiting for the cron — hit `https://sid-ais-collector.<your-subdomain>.workers.dev/collect`.
`{"ok":true,"heard":false}` is a success: it means the stream answered and the
ship simply wasn't in range of a receiver during that window. Try again later,
or when she's near a coast.

### 3. Pages

In the Cloudflare dashboard: **Workers & Pages → Create → Pages → Connect to Git**,
pick this repository, and set

| Setting | Value |
| --- | --- |
| Root directory | `sid-tracker` |
| Build command | *(leave empty)* |
| Build output directory | `public` |

Then under **Settings → Bindings → KV namespace**, bind the same namespace with
the variable name `AIS`. Redeploy so the binding takes effect.

### 4. The subdomain

Your domain is already on Cloudflare, so this is two clicks: **Pages project →
Custom domains → Set up a custom domain →** `sid.yuvrajsingh.cc`. Cloudflare
writes the CNAME itself and issues the certificate. Nothing to configure in DNS
by hand.

## Making it yours

Everything adjustable lives in one `CONFIG` block at the top of the script in
`src/index.template.html`:

- `home` — where distances are measured from. Defaults to Mumbai; the page also
  offers "Use my location" and remembers the answer locally.
- `contract` — his sign-on and sign-off dates, which drive the countdown.
- `watch` — which watch he keeps. `[4, 16]` is the 4–8: 0400–0800 and 1600–2000
  ship's time, so the page knows when he's on the bridge and can't answer.
- `photos` — drop files in `public/photos/` and list them:
  ```js
  photos: [{ src: "photos/sid-bridge.jpg", caption: "Pretending to work" }]
  ```
  Empty slots render as labelled evidence frames, so it looks deliberate until
  you fill them.
- `seed` — the last-known position used before any live feed answers.

Run `npm run build` after editing, and commit `public/index.html`.

## Notes

- The chart is Natural Earth coastline data, projected to Web Mercator at build
  time and drawn on a canvas. No tile server, no map library, no API key,
  nothing to rate-limit. The finer 1:50m layer loads only once you zoom past the
  point where the coarse one stops being honest.
- Day and night palettes are the ECDIS convention, and follow your system theme
  unless you override them with the button.
- Not for navigation. Obviously. If you are using this to con a vessel, stop.
