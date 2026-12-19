import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";

import { chromium, type Browser } from "playwright-core";

import { LabServer, defaultScriptsDir, loadScripts } from "../server.js";
import {
  summarizeRunLog,
  type RawInferenceStats,
  type RawSessionLog,
} from "./metrics.js";
import type {
  BenchmarkArm,
  BenchmarkManifest,
  BenchmarkRunStatus,
  BenchmarkRunSummary,
  BenchmarkRunsFile,
} from "./types.js";

export interface RunBenchmarkOptions {
  manifest: BenchmarkManifest;
  mediaDir: string;
  appDir: string;
  rawDir: string;
  outDir: string;
  scriptsDir?: string;
  weightsPath?: string;
  concurrency?: number;
  onProgress?: (completed: number, total: number, summary: BenchmarkRunSummary) => void;
}

interface BenchmarkJob {
  clip: string;
  script: string;
  scriptVersion: string;
  seed: number;
  arm: BenchmarkArm;
  traceKey: string;
  runKey: string;
}

function sha256Buffer(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

async function sha256File(filePath: string): Promise<string | null> {
  if (!existsSync(filePath)) {
    return null;
  }
  return sha256Buffer(await readFile(filePath));
}

function detectGitCommit(cwd: string): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

function resolveChromeExecutable(): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_PATH;
  }
  const systemChrome = "/opt/google/chrome/chrome";
  return existsSync(systemChrome) ? systemChrome : undefined;
}

function armQueryString(arm: BenchmarkArm, clip: string): string {
  const params = new URLSearchParams();
  params.set("policy", arm);
  if (arm === "c") {
    params.set("ml", "1");
  }
  params.set("clip", clip);
  return "?" + params.toString();
}

async function executeSingleRun(
  browser: Browser,
  job: BenchmarkJob,
  options: {
    manifest: BenchmarkManifest;
    mediaDir: string;
    appDir: string;
    scriptsDir: string;
    rawSplitDir: string;
  },
): Promise<BenchmarkRunSummary> {
  const startedAtIso = new Date().toISOString();
  const wallStart = performance.now();
  const proxyLogFile = path.join(options.rawSplitDir, job.runKey + ".proxy.jsonl");
  const rawLogFile = path.join(options.rawSplitDir, job.runKey + ".json");

  const server = await LabServer.create({
    mediaDir: options.mediaDir,
    appDir: options.appDir,
    scriptsDir: options.scriptsDir,
    script: job.script,
    seed: job.seed,
    logPath: proxyLogFile,
  });

  let status: BenchmarkRunStatus = "completed";
  let errorMessage: string | null = null;
  let sessionLog: RawSessionLog | null = null;
  let inferenceStats: RawInferenceStats | null = null;
  let endNowMs = 0;
  let finalMediaTimeS = 0;
  const pageErrors: string[] = [];

  try {
    const port = await server.listen(0);
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      serviceWorkers: "block",
    });
    try {
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.enable");
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });

      page.on("pageerror", (err) => {
        pageErrors.push("pageerror: " + err.message);
      });
      page.on("crash", () => {
        pageErrors.push("page crashed");
      });

      const url = "http://127.0.0.1:" + port + "/" + armQueryString(job.arm, job.clip);

      // Consistent trace start event: start the network script clock immediately
      // before navigating to the player page.
      server.startRun(job.script, job.seed);
      const runStartMs = performance.now();

      await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: Math.min(options.manifest.startupTimeoutMs, 20_000),
      });

      await page.waitForSelector('#player[data-policy="' + job.arm + '"]', {
        timeout: Math.min(options.manifest.startupTimeoutMs, 15_000),
      });

      // Mute and trigger playback through the standard play button.
      await page.evaluate(() => {
        const video = document.getElementById("video") as HTMLVideoElement | null;
        if (video) {
          video.muted = true;
        }
      });
      await page.click("#play-toggle");

      // Poll until durationMs elapses, playback ends, startup times out, or fatal error occurs.
      let firstFrameSeen = false;
      const targetEndMs = runStartMs + options.manifest.durationMs;
      const hardDeadlineMs = runStartMs + options.manifest.runTimeoutMs;

      while (performance.now() < targetEndMs && performance.now() < hardDeadlineMs) {
        if (pageErrors.length > 0) {
          status = firstFrameSeen ? "playback_failure" : "startup_failure";
          errorMessage = pageErrors.join("; ");
          break;
        }

        const state = await page.evaluate(() => {
          const video = document.getElementById("video") as HTMLVideoElement | null;
          const errEl = document.getElementById("error");
          const api = (
            window as unknown as {
              __bufferlessLog?: { getLog(): RawSessionLog };
            }
          ).__bufferlessLog;
          const summary = api?.getLog()?.summary;
          return {
            currentTime: video?.currentTime ?? 0,
            ended: video?.ended ?? false,
            videoError: video?.error
              ? video.error.message || String(video.error.code)
              : null,
            uiError:
              errEl && !errEl.hidden && errEl.textContent
                ? errEl.textContent.trim()
                : null,
            startupMs: summary?.attemptToFirstFrameMs ?? null,
          };
        });

        if (state.startupMs !== null || state.currentTime > 0.05) {
          firstFrameSeen = true;
        }
        if (state.videoError || state.uiError) {
          status = firstFrameSeen ? "playback_failure" : "startup_failure";
          errorMessage = state.videoError ?? state.uiError;
          break;
        }
        if (state.ended) {
          break;
        }
        if (
          !firstFrameSeen &&
          performance.now() - runStartMs >= options.manifest.startupTimeoutMs
        ) {
          status = "startup_failure";
          errorMessage =
            "Startup timeout: no first frame within " +
            options.manifest.startupTimeoutMs +
            " ms";
          break;
        }

        const remaining = Math.min(500, targetEndMs - performance.now());
        if (remaining > 0) {
          await page.waitForTimeout(remaining);
        }
      }

      if (performance.now() >= hardDeadlineMs && status === "completed") {
        status = "timeout";
        errorMessage =
          "Run exceeded hard timeout of " + options.manifest.runTimeoutMs + " ms";
      }

      const snapshot = await page.evaluate(() => {
        const video = document.getElementById("video") as HTMLVideoElement | null;
        const win = window as unknown as {
          __bufferlessLog?: { getLog(): RawSessionLog };
          __bufferlessInference?: { getStats(): RawInferenceStats };
        };
        return {
          nowMs: performance.now(),
          currentTime: video?.currentTime ?? 0,
          ended: video?.ended ?? false,
          sessionLog: win.__bufferlessLog?.getLog() ?? null,
          inferenceStats: win.__bufferlessInference?.getStats() ?? null,
        };
      });

      endNowMs = snapshot.nowMs;
      finalMediaTimeS = snapshot.currentTime;
      sessionLog = snapshot.sessionLog;
      inferenceStats = snapshot.inferenceStats;

      if (status === "completed") {
        const startup = sessionLog?.summary.attemptToFirstFrameMs ?? null;
        if (startup === null && finalMediaTimeS <= 0.05) {
          status = "startup_failure";
          errorMessage = "Playback never rendered a first frame.";
        }
      }
    } finally {
      await context.close().catch(() => undefined);
    }
  } catch (err) {
    status = status === "completed" ? "playback_failure" : status;
    errorMessage = err instanceof Error ? err.message : String(err);
  } finally {
    server.stopRun();
    await server.close().catch(() => undefined);
  }

  const wallDurationMs = performance.now() - wallStart;
  const summary = summarizeRunLog({
    runKey: job.runKey,
    traceKey: job.traceKey,
    split: options.manifest.split,
    clip: job.clip,
    script: job.script,
    scriptVersion: job.scriptVersion,
    seed: job.seed,
    arm: job.arm,
    startedAtIso,
    wallDurationMs,
    endNowMs,
    finalMediaTimeS,
    status,
    errorMessage,
    sessionLog,
    inferenceStats,
    rawLogFile,
    proxyLogFile,
  });

  await writeFile(
    rawLogFile,
    JSON.stringify(
      {
        summary,
        inferenceStats,
        sessionLog,
      },
      null,
      2,
    ),
    "utf8",
  );

  return summary;
}

export async function runBenchmarkManifest(
  options: RunBenchmarkOptions,
): Promise<BenchmarkRunsFile> {
  const scriptsDir = options.scriptsDir ?? defaultScriptsDir();
  const scripts = await loadScripts(scriptsDir);
  const scriptMap = new Map(scripts.map((s) => [s.name, s]));

  const scriptVersions: Record<string, { version: string; sha256: string }> = {};
  for (const name of options.manifest.scripts) {
    const script = scriptMap.get(name);
    if (!script) {
      throw new Error(`Script "${name}" not found in ${scriptsDir}`);
    }
    const filePath = path.join(scriptsDir, name + ".json");
    const sha = (await sha256File(filePath)) ?? "unknown";
    scriptVersions[name] = { version: script.version, sha256: sha };
  }

  const mediaSegmentsSha256: Record<string, string> = {};
  for (const clip of options.manifest.clips) {
    const segPath = path.join(options.mediaDir, clip, "segments.json");
    const sha = await sha256File(segPath);
    if (!sha) {
      throw new Error(`Media segments.json not found for clip "${clip}" at ${segPath}`);
    }
    mediaSegmentsSha256[clip] = sha;
  }

  const weightsPath =
    options.weightsPath ??
    path.join(options.appDir, "models", "mlp-v2", "weights.json");
  const weightsSha256 = await sha256File(weightsPath);
  let modelVersion: string | null = null;
  if (existsSync(weightsPath)) {
    try {
      const parsed = JSON.parse(await readFile(weightsPath, "utf8")) as {
        model_version?: string;
      };
      modelVersion = parsed.model_version ?? null;
    } catch {
      modelVersion = null;
    }
  }

  const rawSplitDir = path.join(options.rawDir, "raw", options.manifest.split);
  await mkdir(rawSplitDir, { recursive: true });
  await mkdir(options.outDir, { recursive: true });

  const jobs: BenchmarkJob[] = [];
  for (const clip of options.manifest.clips) {
    for (const script of options.manifest.scripts) {
      const scriptVersion = scriptVersions[script]!.version;
      for (const seed of options.manifest.seeds) {
        const traceKey = `${clip}:${script}:seed-${seed}`;
        for (const arm of options.manifest.arms) {
          jobs.push({
            clip,
            script,
            scriptVersion,
            seed,
            arm,
            traceKey,
            runKey: `${clip}__${script}__seed-${seed}__${arm}`,
          });
        }
      }
    }
  }

  const executablePath = resolveChromeExecutable();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: [
      "--autoplay-policy=no-user-gesture-required",
      "--mute-audio",
      "--disable-gpu",
    ],
  });

  const chromiumVersion = browser.version();
  const concurrency = Math.max(
    1,
    options.concurrency ?? options.manifest.concurrency ?? 2,
  );
  const results: BenchmarkRunSummary[] = new Array(jobs.length);
  let nextIndex = 0;
  let completed = 0;

  try {
    const workers = Array.from(
      { length: Math.min(concurrency, jobs.length) },
      async () => {
        while (nextIndex < jobs.length) {
          const idx = nextIndex;
          nextIndex += 1;
          const job = jobs[idx]!;
          const summary = await executeSingleRun(browser, job, {
            manifest: options.manifest,
            mediaDir: options.mediaDir,
            appDir: options.appDir,
            scriptsDir,
            rawSplitDir,
          });
          results[idx] = summary;
          completed += 1;
          options.onProgress?.(completed, jobs.length, summary);
        }
      },
    );
    await Promise.all(workers);
  } finally {
    await browser.close().catch(() => undefined);
  }

  const runsFile: BenchmarkRunsFile = {
    schemaVersion: 1,
    benchmarkId: options.manifest.benchmarkId,
    split: options.manifest.split,
    executedAtIso: new Date().toISOString(),
    gitCommit: detectGitCommit(options.outDir),
    chromiumVersion,
    modelVersion,
    weightsSha256,
    mediaSegmentsSha256,
    scriptVersions,
    manifest: options.manifest,
    runs: results,
  };

  const outFile = path.join(options.outDir, options.manifest.split + "-runs.json");
  await writeFile(outFile, JSON.stringify(runsFile, null, 2) + "\n", "utf8");
  return runsFile;
}
