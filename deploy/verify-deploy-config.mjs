#!/usr/bin/env node
/* global console, fetch, process */
/**
 * Local pre-deploy verification for Cloudflare Pages + R2 artifacts.
 *
 * Checks:
 *   1. player/dist/_headers (immutable asset cache, short-TTL config/manifests, security headers)
 *   2. player/dist/release-config.json (valid JSON, safe stock-default / ML-off / pilot-off defaults)
 *   3. deploy/r2-cors.json (GET/HEAD methods, Range request header, required exposed headers)
 *   4. Optional --media-dir: verifies packaged clip layout and runs live local HTTP
 *      GET, HEAD, OPTIONS (CORS preflight), and Range (206 Partial Content) checks.
 *
 * Does NOT deploy anything or contact any remote service.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");

function parseArgs(argv) {
  let distDir = path.join(repoRoot, "player", "dist");
  let corsFile = path.join(repoRoot, "deploy", "r2-cors.json");
  let mediaDir = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dist" && argv[i + 1]) {
      distDir = path.resolve(argv[++i]);
    } else if (arg === "--cors" && argv[i + 1]) {
      corsFile = path.resolve(argv[++i]);
    } else if (arg === "--media-dir" && argv[i + 1]) {
      mediaDir = path.resolve(argv[++i]);
    }
  }
  return { distDir, corsFile, mediaDir };
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

export function verifyHeadersFile(headersPath) {
  assert(existsSync(headersPath), "Missing _headers file: " + headersPath);
  const content = readFileSync(headersPath, "utf8");

  const requiredSnippets = [
    ["/assets/*", "immutable cache rule for /assets/*"],
    [
      "Cache-Control: public, max-age=31536000, immutable",
      "immutable Cache-Control header",
    ],
    ["/release-config.json", "rule for /release-config.json"],
    [
      "Cache-Control: public, max-age=60, must-revalidate",
      "short-TTL Cache-Control header",
    ],
    ["/replays/*", "short-TTL rule for /replays/*"],
    ["/results-data/*", "short-TTL rule for /results-data/*"],
    ["X-Content-Type-Options: nosniff", "X-Content-Type-Options security header"],
    [
      "Referrer-Policy: strict-origin-when-cross-origin",
      "Referrer-Policy security header",
    ],
  ];

  for (const [snippet, label] of requiredSnippets) {
    assert(content.includes(snippet), "Missing " + label + " in " + headersPath);
  }
  return { ok: true, path: headersPath };
}

export function verifyReleaseConfigFile(configPath) {
  assert(existsSync(configPath), "Missing release-config.json: " + configPath);
  const parsed = JSON.parse(readFileSync(configPath, "utf8"));

  assert(
    parsed.publicDefaultPolicy === "a",
    'release-config.json must keep publicDefaultPolicy === "a" before approval',
  );
  assert(
    parsed.mlEnabled === false,
    "release-config.json must keep mlEnabled === false before approval",
  );
  assert(
    parsed.killSwitch === false,
    "release-config.json must keep killSwitch === false in baseline config",
  );
  assert(
    parsed.pilot && typeof parsed.pilot === "object",
    "release-config.json must include a pilot config object",
  );
  assert(
    parsed.pilot.enabled === false,
    "release-config.json must keep pilot.enabled === false before approval",
  );
  return { ok: true, path: configPath, config: parsed };
}

export function verifyR2CorsFile(corsPath) {
  assert(existsSync(corsPath), "Missing R2 CORS config: " + corsPath);
  const rules = JSON.parse(readFileSync(corsPath, "utf8"));
  assert(
    Array.isArray(rules) && rules.length > 0,
    "r2-cors.json must be a non-empty array",
  );

  const rule = rules[0];
  for (const method of ["GET", "HEAD"]) {
    assert(
      Array.isArray(rule.AllowedMethods) && rule.AllowedMethods.includes(method),
      "r2-cors.json must allow method " + method,
    );
  }
  assert(
    Array.isArray(rule.AllowedHeaders) && rule.AllowedHeaders.includes("Range"),
    "r2-cors.json must allow Range header",
  );
  for (const header of ["Content-Range", "Accept-Ranges", "Content-Length", "ETag"]) {
    assert(
      Array.isArray(rule.ExposeHeaders) && rule.ExposeHeaders.includes(header),
      "r2-cors.json must expose header " + header,
    );
  }
  return { ok: true, path: corsPath, rule };
}

export async function verifyMediaLayoutAndRangeServer(mediaDir, corsRule) {
  assert(existsSync(mediaDir), "Media directory does not exist: " + mediaDir);
  const clips = readdirSync(mediaDir).filter((name) => {
    const full = path.join(mediaDir, name);
    return statSync(full).isDirectory() && existsSync(path.join(full, "manifest.mpd"));
  });
  assert(clips.length > 0, "No packaged clips with manifest.mpd found in " + mediaDir);

  const sampleClip = clips[0];
  const clipDir = path.join(mediaDir, sampleClip);
  for (const required of ["manifest.mpd", "segments.json", "progressive.mp4"]) {
    assert(
      existsSync(path.join(clipDir, required)),
      "Missing " + required + " in clip " + sampleClip,
    );
  }
  const m4sFiles = readdirSync(clipDir).filter((f) => f.endsWith(".m4s"));
  assert(m4sFiles.length > 0, "No .m4s segments found in clip " + sampleClip);

  const origin =
    Array.isArray(corsRule.AllowedOrigins) && corsRule.AllowedOrigins.length > 0
      ? corsRule.AllowedOrigins[0]
      : "*";

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || "/").split("?")[0];
    const target = path.resolve(mediaDir, "." + urlPath);
    if (!target.startsWith(mediaDir + path.sep) || !existsSync(target)) {
      res.statusCode = 404;
      res.end();
      return;
    }

    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", corsRule.AllowedMethods.join(", "));
    res.setHeader("Access-Control-Allow-Headers", corsRule.AllowedHeaders.join(", "));
    res.setHeader("Access-Control-Expose-Headers", corsRule.ExposeHeaders.join(", "));
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("ETag", '"local-verify"');

    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    const buf = readFileSync(target);
    if (req.method === "HEAD") {
      res.statusCode = 200;
      res.setHeader("Content-Length", String(buf.length));
      res.end();
      return;
    }

    const range = req.headers.range;
    if (range) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(range);
      if (match) {
        const start = Number.parseInt(match[1], 10);
        const end = match[2]
          ? Math.min(Number.parseInt(match[2], 10), buf.length - 1)
          : buf.length - 1;
        const slice = buf.subarray(start, end + 1);
        res.statusCode = 206;
        res.setHeader("Content-Range", `bytes ${start}-${end}/${buf.length}`);
        res.setHeader("Content-Length", String(slice.length));
        res.end(slice);
        return;
      }
    }

    res.statusCode = 200;
    res.setHeader("Content-Length", String(buf.length));
    res.end(buf);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const preflight = await fetch(`${baseUrl}/${sampleClip}/progressive.mp4`, {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "Range",
      },
    });
    assert(
      preflight.status === 204,
      "CORS preflight expected 204, got " + preflight.status,
    );
    assert(
      preflight.headers.get("access-control-allow-origin") === origin,
      "CORS preflight missing Access-Control-Allow-Origin",
    );

    const headRes = await fetch(`${baseUrl}/${sampleClip}/manifest.mpd`, {
      method: "HEAD",
      headers: { Origin: origin },
    });
    assert(
      headRes.status === 200,
      "HEAD manifest.mpd expected 200, got " + headRes.status,
    );
    assert(
      headRes.headers.get("accept-ranges") === "bytes",
      "HEAD response missing Accept-Ranges: bytes",
    );

    const rangeRes = await fetch(`${baseUrl}/${sampleClip}/progressive.mp4`, {
      method: "GET",
      headers: { Origin: origin, Range: "bytes=0-1023" },
    });
    assert(
      rangeRes.status === 206,
      "Range request expected 206, got " + rangeRes.status,
    );
    const rangeBytes = new Uint8Array(await rangeRes.arrayBuffer());
    assert(
      rangeBytes.byteLength === 1024,
      "Range request expected 1024 bytes, got " + rangeBytes.byteLength,
    );
    assert(
      /^bytes 0-1023\/\d+$/.test(rangeRes.headers.get("content-range") || ""),
      "Range response missing valid Content-Range header",
    );
    assert(
      (rangeRes.headers.get("access-control-expose-headers") || "").includes(
        "Content-Range",
      ),
      "Range response missing Access-Control-Expose-Headers: Content-Range",
    );

    return { ok: true, clips, sampleClip, m4sCount: m4sFiles.length };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function main() {
  const { distDir, corsFile, mediaDir } = parseArgs(process.argv.slice(2));
  const headersResult = verifyHeadersFile(path.join(distDir, "_headers"));
  const releaseResult = verifyReleaseConfigFile(
    path.join(distDir, "release-config.json"),
  );
  const corsResult = verifyR2CorsFile(corsFile);

  console.log("[ok] _headers verified:", headersResult.path);
  console.log("[ok] release-config.json verified:", releaseResult.path);
  console.log("[ok] r2-cors.json verified:", corsResult.path);

  if (mediaDir) {
    const mediaResult = await verifyMediaLayoutAndRangeServer(
      mediaDir,
      corsResult.rule,
    );
    console.log(
      `[ok] media layout + local Range/CORS server verified: clips=[${mediaResult.clips.join(", ")}] sample=${mediaResult.sampleClip} (${mediaResult.m4sCount} .m4s segments)`,
    );
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((err) => {
    console.error("[fail]", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
