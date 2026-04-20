interface Env {
  ALLOWED_HOSTS?: string;
  UPSTREAM_REFERER?: string;
  USER_AGENT?: string;
  CORS_ORIGIN?: string;
}

const MANIFEST_CONTENT_TYPES = [
  "application/vnd.apple.mpegurl",
  "application/x-mpegurl",
  "audio/mpegurl",
  "audio/x-mpegurl"
];

const ETB1_MASTER = "https://cdn1.etbon.eus/etb1/index.m3u8";
const ETB1_STABLE = "https://cdn1.etbon.eus/etb1/index_1.m3u8";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return handlePreflight(request, env);
    }

    const url = new URL(request.url);

    if (url.pathname === "/" || url.pathname === "") {
      return withCors(
        request,
        env,
        new Response(
          JSON.stringify(
            {
              ok: true,
              version: "2026-04-18.2",
              usage: "GET /proxy?url=<absolute-http(s)-url>",
              shortcuts: ["/etb1.m3u8", "/etb1-master.m3u8"],
              example:
                "/proxy?url=https%3A%2F%2Fcdn1.etbon.eus%2Fetb1%2Findex.m3u8"
            },
            null,
            2
          ),
          {
            status: 200,
            headers: { "content-type": "application/json; charset=utf-8" }
          }
        )
      );
    }

    if (url.pathname === "/etb1.m3u8") {
      url.pathname = "/proxy";
      url.search = `?url=${encodeURIComponent(ETB1_STABLE)}`;
    }

    if (url.pathname === "/etb1-master.m3u8") {
      url.pathname = "/proxy";
      url.search = `?url=${encodeURIComponent(ETB1_MASTER)}`;
    }

    if (url.pathname === "/etb1-1.m3u8") {
      url.pathname = "/proxy";
      url.search = `?url=${encodeURIComponent(ETB1_STABLE)}`;
    }

    if (url.pathname === "/debug") {
      if (request.method !== "GET") {
        return withCors(
          request,
          env,
          new Response("Method Not Allowed", { status: 405 })
        );
      }

      const target = getTargetUrl(url);
      if (!target) {
        return withCors(
          request,
          env,
          new Response("Missing or invalid `url` query parameter", { status: 400 })
        );
      }

      if (!isAllowedHost(target, env.ALLOWED_HOSTS)) {
        return withCors(
          request,
          env,
          new Response("Host not allowed", { status: 403 })
        );
      }

      const upstreamRes = await fetchUpstreamWithRetry(request, target, env, {
        forwardRange: false
      });
      const body = await upstreamRes.text();

      const lines = body.split(/\r?\n/);
      const mediaSequence =
        lines
          .find((line) => line.startsWith("#EXT-X-MEDIA-SEQUENCE:"))
          ?.split(":", 2)[1] ?? null;
      const keyLine = lines.find((line) => line.startsWith("#EXT-X-KEY:")) ?? null;
      const keyMethod = keyLine
        ? extractHlsAttribute(keyLine, "METHOD")
        : null;

      const ray = request.headers.get("cf-ray");
      const reqCf = request as Request & {
        cf?: { colo?: string; country?: string };
      };

      const result = {
        ok: true,
        target: target.toString(),
        worker: {
          colo: reqCf.cf?.colo ?? (ray?.split("-")[1] ?? null),
          country: reqCf.cf?.country ?? request.headers.get("cf-ipcountry") ?? null,
          ray
        },
        upstream: {
          status: upstreamRes.status,
          contentType: upstreamRes.headers.get("content-type"),
          geoMode: upstreamRes.headers.get("x-geo-mode"),
          geoCountry: upstreamRes.headers.get("x-geo-country"),
          cache: upstreamRes.headers.get("x-cache")
        },
        hls: {
          hasExtXKey: keyLine !== null,
          keyMethod,
          mediaSequence,
          lineCount: lines.length
        }
      };

      return withCors(
        request,
        env,
        new Response(JSON.stringify(result, null, 2), {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8" }
        })
      );
    }

    if (url.pathname !== "/proxy") {
      return withCors(
        request,
        env,
        new Response("Not Found", { status: 404 })
      );
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return withCors(
        request,
        env,
        new Response("Method Not Allowed", { status: 405 })
      );
    }

    const target = getTargetUrl(url);
    if (!target) {
      return withCors(
        request,
        env,
        new Response("Missing or invalid `url` query parameter", { status: 400 })
      );
    }

    if (!isAllowedHost(target, env.ALLOWED_HOSTS)) {
      return withCors(
        request,
        env,
        new Response("Host not allowed", { status: 403 })
      );
    }

    const requestTargetsManifest = target.pathname.toLowerCase().endsWith(".m3u8");
    const upstreamRes = await fetchUpstreamWithRetry(request, target, env, {
      forwardRange: !requestTargetsManifest
    });

    if (upstreamRes.status >= 400) {
      return withCors(request, env, passthroughResponse(upstreamRes));
    }

    const ct = upstreamRes.headers.get("content-type")?.toLowerCase() ?? "";
    const isManifest =
      target.pathname.toLowerCase().endsWith(".m3u8") ||
      MANIFEST_CONTENT_TYPES.some((m) => ct.includes(m));

    if (!isManifest || request.method === "HEAD") {
      return withCors(request, env, passthroughResponse(upstreamRes));
    }

    const text = await upstreamRes.text();
    if (!text.trimStart().startsWith("#EXTM3U")) {
      return withCors(
        request,
        env,
        new Response("Upstream response is not a valid HLS manifest", {
          status: 502,
          headers: { "content-type": "text/plain; charset=utf-8" }
        })
      );
    }
    const rewritten = rewriteM3U8(
      text,
      target,
      `${url.origin}/proxy?url=`
    );

    const headers = passthroughHeaders(upstreamRes.headers);
    headers.set("content-type", "application/vnd.apple.mpegurl; charset=utf-8");
    headers.delete("content-length");
    headers.delete("content-range");
    headers.delete("accept-ranges");

    return withCors(
      request,
      env,
      new Response(rewritten, {
        status: 200,
        statusText: "OK",
        headers
      })
    );
  }
};

function getTargetUrl(requestUrl: URL): URL | null {
  const raw = requestUrl.searchParams.get("url");
  if (!raw) return null;

  try {
    const target = new URL(raw);
    if (target.protocol !== "https:" && target.protocol !== "http:") {
      return null;
    }
    return target;
  } catch {
    return null;
  }
}

async function fetchUpstreamWithRetry(
  request: Request,
  target: URL,
  env: Env,
  options: { forwardRange?: boolean } = {},
  attempts = 3
): Promise<Response> {
  let lastError: unknown;

  for (let i = 0; i < attempts; i++) {
    try {
      const upstreamReq = buildUpstreamRequest(request, target, env, options);
      const res = await fetch(upstreamReq);

      if (!shouldRetryStatus(res.status) || i === attempts - 1) {
        return res;
      }
    } catch (err) {
      lastError = err;
      if (i === attempts - 1) {
        throw err;
      }
    }

    await sleep(120 * (i + 1));
  }

  throw lastError ?? new Error("Upstream fetch failed");
}

function shouldRetryStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAllowedHost(target: URL, allowlistRaw?: string): boolean {
  const allowlist = (allowlistRaw ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);

  if (allowlist.length === 0) return true;

  const host = target.hostname.toLowerCase();
  return allowlist.some((entry) => host === entry || host.endsWith(`.${entry}`));
}

function buildUpstreamRequest(
  request: Request,
  target: URL,
  env: Env,
  options: { forwardRange?: boolean } = {}
): Request {
  const headers = new Headers();

  copyHeader(request.headers, headers, "accept");
  copyHeader(request.headers, headers, "accept-language");
  if (options.forwardRange !== false) {
    copyHeader(request.headers, headers, "range");
  }
  copyHeader(request.headers, headers, "if-none-match");
  copyHeader(request.headers, headers, "if-modified-since");

  headers.set("referer", env.UPSTREAM_REFERER ?? `${target.origin}/`);

  if (env.USER_AGENT && env.USER_AGENT.trim()) {
    headers.set("user-agent", env.USER_AGENT.trim());
  }

  return new Request(target.toString(), {
    method: request.method,
    headers,
    redirect: "follow"
  });
}

function copyHeader(from: Headers, to: Headers, key: string): void {
  const value = from.get(key);
  if (value) to.set(key, value);
}

function rewriteM3U8(manifest: string, baseUrl: URL, proxyPrefix: string): string {
  const lines = manifest.split(/\r?\n/);
  const out = lines.map((line) => rewriteManifestLine(line, baseUrl, proxyPrefix));
  return out.join("\n");
}

function rewriteManifestLine(line: string, baseUrl: URL, proxyPrefix: string): string {
  const trimmed = line.trim();
  if (!trimmed) return line;

  if (trimmed.startsWith("#")) {
    if (!trimmed.includes("URI=")) return line;
    return line.replace(/URI="([^"]+)"/g, (_full, uri: string) => {
      const absolute = toAbsoluteHttpUrl(uri, baseUrl);
      if (!absolute) {
        return `URI="${uri}"`;
      }
      return `URI="${proxyPrefix}${encodeURIComponent(absolute)}"`;
    });
  }

  const absolute = toAbsoluteHttpUrl(trimmed, baseUrl);
  if (!absolute) return line;
  return `${proxyPrefix}${encodeURIComponent(absolute)}`;
}

function extractHlsAttribute(tagLine: string, key: string): string | null {
  const regex = new RegExp(`${key}=([^,]+)`);
  const match = tagLine.match(regex);
  if (!match) return null;
  return match[1].replace(/^"|"$/g, "");
}

function toAbsoluteHttpUrl(value: string, baseUrl: URL): string | null {
  const hasScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(value);

  if (hasScheme && !value.startsWith("http://") && !value.startsWith("https://")) {
    return null;
  }

  try {
    const absolute = new URL(value, baseUrl);
    if (absolute.protocol !== "http:" && absolute.protocol !== "https:") {
      return null;
    }
    return absolute.toString();
  } catch {
    return null;
  }
}

function passthroughHeaders(source: Headers): Headers {
  const headers = new Headers();
  const keep = [
    "content-type",
    "cache-control",
    "etag",
    "last-modified",
    "expires",
    "accept-ranges",
    "content-range",
    "date"
  ];

  for (const key of keep) {
    const value = source.get(key);
    if (value) headers.set(key, value);
  }

  return headers;
}

function passthroughResponse(upstreamRes: Response): Response {
  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers: passthroughHeaders(upstreamRes.headers)
  });
}

function withCors(request: Request, env: Env, response: Response): Response {
  const origin = env.CORS_ORIGIN?.trim() || "*";
  const headers = new Headers(response.headers);

  headers.set("access-control-allow-origin", origin);
  headers.set("access-control-allow-methods", "GET,HEAD,OPTIONS");
  headers.set(
    "access-control-allow-headers",
    request.headers.get("access-control-request-headers") || "*"
  );
  headers.set(
    "access-control-expose-headers",
    "content-type, content-length, content-range, accept-ranges, cache-control, etag"
  );

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function handlePreflight(request: Request, env: Env): Response {
  return withCors(
    request,
    env,
    new Response(null, {
      status: 204,
      headers: {
        "access-control-max-age": "86400"
      }
    })
  );
}
