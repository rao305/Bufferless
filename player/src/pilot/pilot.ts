/**
 * Opt-in A/B pilot assignment, kill switch, error-rate guardrail, and
 * privacy-safe event schema validator.
 *
 * Kept DISABLED by default in release-config.json until controlled benchmark
 * gates, shadow-mode checks, and explicit maintainer approval are all complete.
 */

import type { CoarseBrowserFamily } from "../browser/support.js";
import type { StorageLike } from "../instrumentation/session-log.js";
import type { PilotConfig, ReleaseConfig } from "../release-config.js";

export type PilotArm = "stock" | "ml";

export type PilotAssignmentReason =
  | "kill_switch"
  | "ml_disabled"
  | "pilot_disabled"
  | "standard_override"
  | "benchmark_gate_unmet"
  | "shadow_gate_unmet"
  | "error_guardrail"
  | "assigned_ml"
  | "assigned_stock";

export interface PilotGateState {
  benchmarkPassed: boolean;
  shadowPassed: boolean;
}

export interface PilotAssignment {
  pilotId: string;
  arm: PilotArm;
  bucket: number;
  reason: PilotAssignmentReason;
  eligible: boolean;
}

export const PILOT_ID_STORAGE_KEY = "bufferless:pilot-id";
export const PILOT_EVENT_MAX_BYTES = 4096;

/**
 * Generates or retrieves an anonymous random pilot identifier stored locally.
 * Never uses names, emails, browsing history, or raw IPs.
 */
export function getOrCreatePilotId(storage?: StorageLike | null): string {
  if (storage) {
    try {
      const existing = storage.getItem(PILOT_ID_STORAGE_KEY);
      if (existing && /^[a-z0-9-]{8,64}$/i.test(existing)) {
        return existing;
      }
    } catch {
      // Storage unavailable; fall back to ephemeral ID.
    }
  }

  const cryptoObj = globalThis.crypto as Crypto | undefined;
  const fresh =
    cryptoObj && typeof cryptoObj.randomUUID === "function"
      ? cryptoObj.randomUUID()
      : "pilot-" +
        Date.now().toString(36) +
        "-" +
        Math.random().toString(36).slice(2, 12);

  if (storage) {
    try {
      storage.setItem(PILOT_ID_STORAGE_KEY, fresh);
    } catch {
      // Ignore storage write failures.
    }
  }
  return fresh;
}

/**
 * Deterministic 32-bit FNV-1a hash normalized to [0, 1) for consistent
 * per-pilot-ID weighted bucketing.
 */
export function hashToUnitInterval(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  // Murmur3 32-bit avalanche finalizer for uniform bucketing across sequential IDs.
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return (hash >>> 0) / 0x100000000;
}

/**
 * Assigns a pilot ID consistently to "ml" or "stock" weighted by mlShare
 * (e.g., 0.1 => 10% ML, 90% stock).
 */
export function assignPilotArm(
  pilotId: string,
  mlShare: number,
): { arm: PilotArm; bucket: number } {
  const clampedShare = Number.isFinite(mlShare) ? Math.min(1, Math.max(0, mlShare)) : 0;
  const bucket = hashToUnitInterval(pilotId);
  return {
    arm: bucket < clampedShare ? "ml" : "stock",
    bucket,
  };
}

export interface ResolvePilotOptions {
  pilotId: string;
  config: ReleaseConfig;
  gates: PilotGateState;
  userStandardOverride?: boolean;
  guardrailTripped?: boolean;
}

/**
 * Resolves the effective pilot arm while strictly enforcing:
 * 1. Global killSwitch
 * 2. mlEnabled flag
 * 3. pilot.enabled flag
 * 4. User's Standard playback override
 * 5. Benchmark and shadow promotion gates
 * 6. Session error-rate guardrail
 */
export function resolvePilotAssignment(options: ResolvePilotOptions): PilotAssignment {
  const { pilotId, config, gates } = options;
  const pilot: PilotConfig = config.pilot;
  const { arm, bucket } = assignPilotArm(pilotId, pilot.mlShare);

  if (config.killSwitch) {
    return { pilotId, arm: "stock", bucket, reason: "kill_switch", eligible: false };
  }
  if (!config.mlEnabled) {
    return { pilotId, arm: "stock", bucket, reason: "ml_disabled", eligible: false };
  }
  if (!pilot.enabled) {
    return { pilotId, arm: "stock", bucket, reason: "pilot_disabled", eligible: false };
  }
  if (options.userStandardOverride) {
    return {
      pilotId,
      arm: "stock",
      bucket,
      reason: "standard_override",
      eligible: false,
    };
  }
  if (pilot.minBenchmarkPassed && !gates.benchmarkPassed) {
    return {
      pilotId,
      arm: "stock",
      bucket,
      reason: "benchmark_gate_unmet",
      eligible: false,
    };
  }
  if (pilot.minShadowPassed && !gates.shadowPassed) {
    return {
      pilotId,
      arm: "stock",
      bucket,
      reason: "shadow_gate_unmet",
      eligible: false,
    };
  }
  if (options.guardrailTripped) {
    return {
      pilotId,
      arm: "stock",
      bucket,
      reason: "error_guardrail",
      eligible: false,
    };
  }

  return {
    pilotId,
    arm,
    bucket,
    reason: arm === "ml" ? "assigned_ml" : "assigned_stock",
    eligible: true,
  };
}

/**
 * Automatic session error-rate guardrail: disables ML assignment for the
 * session if startup failures or playback errors exceed the configured rate.
 */
export class PilotErrorGuardrail {
  private readonly maxErrorRate: number;
  private attempts = 0;
  private startupFailures = 0;
  private playbackErrors = 0;
  private tripped = false;

  constructor(maxErrorRate = 0.05) {
    this.maxErrorRate =
      Number.isFinite(maxErrorRate) && maxErrorRate >= 0 ? maxErrorRate : 0.05;
  }

  recordAttempt(): void {
    this.attempts += 1;
  }

  recordStartupFailure(): void {
    this.startupFailures += 1;
    this.evaluate();
  }

  recordPlaybackError(): void {
    this.playbackErrors += 1;
    this.evaluate();
  }

  private evaluate(): void {
    const denom = Math.max(1, this.attempts);
    const rate = (this.startupFailures + this.playbackErrors) / denom;
    if (rate > this.maxErrorRate) {
      this.tripped = true;
    }
  }

  isTripped(): boolean {
    return this.tripped;
  }

  getErrorRate(): number {
    if (this.attempts === 0 && this.startupFailures + this.playbackErrors === 0) {
      return 0;
    }
    return (this.startupFailures + this.playbackErrors) / Math.max(1, this.attempts);
  }

  getStats(): {
    attempts: number;
    startupFailures: number;
    playbackErrors: number;
    errorRate: number;
    tripped: boolean;
  } {
    return {
      attempts: this.attempts,
      startupFailures: this.startupFailures,
      playbackErrors: this.playbackErrors,
      errorRate: this.getErrorRate(),
      tripped: this.tripped,
    };
  }
}

export interface PilotTelemetryEvent {
  schemaVersion: 1;
  pilotId: string;
  arm: PilotArm;
  clipId: string;
  browserFamily: CoarseBrowserFamily;
  startupDelayMs: number | null;
  rebufferCount: number;
  rebufferDurationMs: number;
  playedDurationMs: number;
  qualitySwitchCount: number;
  playbackErrors: number;
}

const FORBIDDEN_PII_KEYS = new Set([
  "name",
  "fullname",
  "username",
  "email",
  "ip",
  "rawip",
  "ipaddress",
  "clientip",
  "url",
  "href",
  "referrer",
  "referer",
  "history",
  "browsinghistory",
  "useragent",
  "cookie",
  "cookies",
  "token",
  "phone",
  "address",
]);

const ALLOWED_EVENT_KEYS = new Set([
  "schemaVersion",
  "pilotId",
  "arm",
  "clipId",
  "browserFamily",
  "startupDelayMs",
  "rebufferCount",
  "rebufferDurationMs",
  "playedDurationMs",
  "qualitySwitchCount",
  "playbackErrors",
]);

const ALLOWED_BROWSER_FAMILIES = new Set<CoarseBrowserFamily>([
  "desktop-chromium",
  "android-chrome",
  "iphone-safari",
  "other",
]);

function findForbiddenKey(value: unknown): string | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findForbiddenKey(item);
      if (found) {
        return found;
      }
    }
    return null;
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (FORBIDDEN_PII_KEYS.has(normalized)) {
      return key;
    }
    const found = findForbiddenKey(nested);
    if (found) {
      return found;
    }
  }
  return null;
}

export type PilotEventValidationResult =
  | { ok: true; event: PilotTelemetryEvent; bytes: number }
  | { ok: false; reason: string };

/**
 * Strictly validates a pilot telemetry payload before it could ever be sent:
 * - Rejects any PII field (names, emails, raw IPs, browsing history, URLs, userAgent)
 * - Rejects unknown fields outside the minimal technical schema
 * - Enforces the 4 KB payload cap
 */
export function validatePilotEvent(
  raw: unknown,
  maxBytes = PILOT_EVENT_MAX_BYTES,
): PilotEventValidationResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, reason: "event must be a JSON object" };
  }

  const forbidden = findForbiddenKey(raw);
  if (forbidden) {
    return { ok: false, reason: "forbidden PII field: " + forbidden };
  }

  const serialized = JSON.stringify(raw);
  const bytes = new TextEncoder().encode(serialized).byteLength;
  if (bytes > maxBytes) {
    return {
      ok: false,
      reason: "payload exceeds cap (" + bytes + " > " + maxBytes + " bytes)",
    };
  }

  const rec = raw as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (!ALLOWED_EVENT_KEYS.has(key)) {
      return { ok: false, reason: "unexpected field: " + key };
    }
  }

  if (rec.schemaVersion !== 1) {
    return { ok: false, reason: "schemaVersion must be 1" };
  }
  if (typeof rec.pilotId !== "string" || !/^[a-z0-9-]{8,64}$/i.test(rec.pilotId)) {
    return { ok: false, reason: "pilotId must be an anonymous random identifier" };
  }
  if (rec.arm !== "stock" && rec.arm !== "ml") {
    return { ok: false, reason: 'arm must be "stock" or "ml"' };
  }
  if (
    typeof rec.clipId !== "string" ||
    rec.clipId.length === 0 ||
    rec.clipId.length > 64
  ) {
    return { ok: false, reason: "clipId must be a short clip identifier" };
  }
  if (
    typeof rec.browserFamily !== "string" ||
    !ALLOWED_BROWSER_FAMILIES.has(rec.browserFamily as CoarseBrowserFamily)
  ) {
    return { ok: false, reason: "browserFamily must be a coarse browser family" };
  }

  const nonNegInt = (v: unknown) =>
    typeof v === "number" && Number.isInteger(v) && v >= 0;
  const nonNegNum = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0;

  if (rec.startupDelayMs !== null && !nonNegNum(rec.startupDelayMs)) {
    return {
      ok: false,
      reason: "startupDelayMs must be a non-negative number or null",
    };
  }
  if (!nonNegInt(rec.rebufferCount)) {
    return { ok: false, reason: "rebufferCount must be a non-negative integer" };
  }
  if (!nonNegNum(rec.rebufferDurationMs)) {
    return { ok: false, reason: "rebufferDurationMs must be a non-negative number" };
  }
  if (!nonNegNum(rec.playedDurationMs)) {
    return { ok: false, reason: "playedDurationMs must be a non-negative number" };
  }
  if (!nonNegInt(rec.qualitySwitchCount)) {
    return { ok: false, reason: "qualitySwitchCount must be a non-negative integer" };
  }
  if (!nonNegInt(rec.playbackErrors)) {
    return { ok: false, reason: "playbackErrors must be a non-negative integer" };
  }

  return {
    ok: true,
    bytes,
    event: {
      schemaVersion: 1,
      pilotId: rec.pilotId,
      arm: rec.arm,
      clipId: rec.clipId,
      browserFamily: rec.browserFamily as CoarseBrowserFamily,
      startupDelayMs: rec.startupDelayMs as number | null,
      rebufferCount: rec.rebufferCount as number,
      rebufferDurationMs: rec.rebufferDurationMs as number,
      playedDurationMs: rec.playedDurationMs as number,
      qualitySwitchCount: rec.qualitySwitchCount as number,
      playbackErrors: rec.playbackErrors as number,
    },
  };
}
