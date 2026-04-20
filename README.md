# ETB HLS Proxy (Cloudflare Workers)

Cloudflare Worker that proxies HLS playlists and media segments for ETB streams.

It accepts a source URL, fetches it upstream, and rewrites `.m3u8` entries so all nested requests (variant playlists and `.ts` segments) continue to flow through the Worker.

This is useful for consistent playback paths in VLC/Chromecast and for adding a controlled proxy layer (headers, CORS, host allowlist, placement hints).

## How it works

- Endpoint: `GET /proxy?url=<absolute-http(s)-url>`
- Debug endpoint: `GET /debug?url=<absolute-http(s)-url>`
- Shortcuts:
  - `GET /etb1.m3u8` (fixed/stable ETB1 variant playlist)
  - `GET /etb1-master.m3u8` (ETB1 master playlist)
- For HLS manifests (`.m3u8`):
  - rewrites media/playlist lines to Worker `/proxy?...`
  - rewrites `URI="..."` attributes when they are HTTP(S)
  - leaves non-HTTP URI schemes untouched (for example `skd://...`)
- For non-manifest resources (segments, init files, etc.):
  - streams upstream response as-is
- Adds CORS headers for player compatibility.
- `/debug` reports Worker colo/country, upstream geo headers, and whether the playlist contains `#EXT-X-KEY`.

## Current project behavior

- Host allowlist is enabled (`ALLOWED_HOSTS=cdn1.etbon.eus`).
- Upstream referer defaults to `https://etbon.eus/`.
- Placement hint is configured toward Spain (`gcp:europe-southwest1`) to improve proximity.

## Project files

- `src/index.ts`: Worker proxy logic and HLS rewrite.
- `wrangler.toml`: Worker name, entrypoint, env vars, placement config.
- `package.json`: scripts and dependencies.
- `tsconfig.json`: TypeScript config.

## Local development

```bash
npm install
npm run dev
```

Try locally:

```text
http://127.0.0.1:8787/proxy?url=https%3A%2F%2Fcdn1.etbon.eus%2Fetb1%2Findex.m3u8
```

## Deploy

Set your Cloudflare API token first:

```bash
export CLOUDFLARE_API_TOKEN="..."
```

Then deploy:

```bash
npm run deploy
```

## Usage after deploy

```text
https://<your-worker-domain>/proxy?url=https%3A%2F%2Fcdn1.etbon.eus%2Fetb1%2Findex.m3u8
```

Use that URL in VLC or casting workflows so all child requests stay on the same proxy path.

Simpler direct URLs:

```text
https://<your-worker-domain>/etb1.m3u8
https://<your-worker-domain>/etb1-master.m3u8
```

## Watch ETB1 in VLC (quick)

Use this URL:

```text
https://etbon-hls-proxy.xezpeleta.workers.dev/etb1.m3u8
```

VLC GUI:

1. Open VLC.
2. Go to `Media` -> `Open Network Stream`.
3. Paste the URL above.
4. Click `Play`.

VLC CLI:

```bash
vlc "https://etbon-hls-proxy.xezpeleta.workers.dev/etb1.m3u8"
```

If playback is unstable, try:

```bash
cvlc --avcodec-hw=none --network-caching=5000 "https://etbon-hls-proxy.xezpeleta.workers.dev/etb1.m3u8"
```

## Web player (GitHub Pages)

This repo includes a fullscreen web player in `docs/`:

- `docs/index.html`
- `docs/styles.css`
- `docs/app.js`

It plays ETB1 through the Worker proxy in fullscreen.

For Chromecast, use the small Cast button shown in compatible Chrome browsers.
If unavailable, you can still use Chrome's built-in Cast menu (tab/media cast).

The web player includes a source switcher with two options:

- `ETB1 ON`
- `ETB1 ON TDT`

You can preselect by URL query parameter:

```text
https://xezpeleta.github.io/etb-muga-gabe/?source=etb1on
https://xezpeleta.github.io/etb-muga-gabe/?source=etb1on-tdt
```

To publish with GitHub Pages:

1. Push the repo to GitHub.
2. Open repository settings -> Pages.
3. Set source to `main` branch, folder `/docs`.
4. Save and wait for deployment.

## Config options (`wrangler.toml`)

- `ALLOWED_HOSTS`: comma-separated hostname allowlist.
- `UPSTREAM_REFERER`: referer sent upstream.
- `USER_AGENT`: optional custom user-agent for upstream fetches.
- `CORS_ORIGIN`: CORS allow-origin value.

## Limitations

- HLS-focused proxy (`.m3u8`); not a full DASH proxy.
- Does not decrypt or bypass DRM.
- Geo/access restrictions can still apply depending on upstream behavior.

## Cloudflare Free plan limits (important)

For this kind of HLS proxy, limits are mostly about request volume and execution quotas, not raw transfer alone.

- There is no simple "unlimited streaming bandwidth" guarantee on Free.
- Workers Free plan is constrained by per-day request quotas and runtime/platform limits.
- HLS generates many requests (playlist refresh + one request per segment), so quotas can be consumed quickly.
- In practice, long viewing sessions and multiple viewers can hit Free limits fast.

Rule of thumb:

- At 1 segment every 6 seconds, one viewer already creates ~10 segment requests/minute plus playlist refresh requests.
- Multiply that by concurrent viewers to estimate daily request usage.

Always verify current quotas/limits in Cloudflare's official Workers limits page, since values can change by plan and date.

Use responsibly and comply with content licensing and local regulations.
