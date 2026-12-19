import {
  DEFAULT_POLICY,
  isPolicyId,
  selectPolicy,
  type PolicyId,
} from "./policy/policies.js";

export interface PilotConfig {
  /** Keeps the opt-in A/B pilot disabled until explicitly approved. */
  enabled: boolean;
  /** Fraction of eligible pilot sessions assigned to ML (weighted toward stock, e.g. 0.1). */
  mlShare: number;
  /** Requires controlled benchmark gates to pass before pilot assignment activates. */
  minBenchmarkPassed: boolean;
  /** Requires shadow-mode forecast checks to pass before pilot assignment activates. */
  minShadowPassed: boolean;
  /** Maximum tolerable session error rate before ML assignment automatically trips off. */
  errorGuardrailMaxRate: number;
}

export interface ReleaseConfig {
  /** Default policy for public visits without an explicit ?policy= parameter. */
  publicDefaultPolicy: PolicyId;
  /** Enables Policy C and background model loading when not blocked by killSwitch. */
  mlEnabled: boolean;
  /** Emergency kill switch. When true, ML is disabled globally regardless of query flags. */
  killSwitch: boolean;
  /** Opt-in A/B pilot settings; always disabled when killSwitch is true or mlEnabled is false. */
  pilot: PilotConfig;
}

export const RELEASE_CONFIG_URL = "/release-config.json";

export const DEFAULT_PILOT_CONFIG: PilotConfig = {
  enabled: false,
  mlShare: 0.1,
  minBenchmarkPassed: true,
  minShadowPassed: true,
  errorGuardrailMaxRate: 0.05,
};

export const DEFAULT_RELEASE_CONFIG: ReleaseConfig = {
  publicDefaultPolicy: DEFAULT_POLICY,
  mlEnabled: false,
  killSwitch: false,
  pilot: { ...DEFAULT_PILOT_CONFIG },
};

export type MlDisabledReason = "kill_switch" | "ml_disabled" | "query_disabled";

export interface ResolvedPolicy {
  requestedPolicy: PolicyId | null;
  effectivePolicy: PolicyId;
  mlActive: boolean;
  disabledReason: MlDisabledReason | null;
  ignoredValue: string | null;
}

function parsePilotConfig(
  raw: unknown,
  mlEnabled: boolean,
  killSwitch: boolean,
): PilotConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_PILOT_CONFIG };
  }
  const rec = raw as Record<string, unknown>;
  const mlShare =
    typeof rec.mlShare === "number" && Number.isFinite(rec.mlShare)
      ? Math.min(1, Math.max(0, rec.mlShare))
      : DEFAULT_PILOT_CONFIG.mlShare;
  const errorGuardrailMaxRate =
    typeof rec.errorGuardrailMaxRate === "number" &&
    Number.isFinite(rec.errorGuardrailMaxRate) &&
    rec.errorGuardrailMaxRate >= 0
      ? Math.min(1, rec.errorGuardrailMaxRate)
      : DEFAULT_PILOT_CONFIG.errorGuardrailMaxRate;

  return {
    enabled: !killSwitch && mlEnabled && rec.enabled === true,
    mlShare,
    minBenchmarkPassed: rec.minBenchmarkPassed !== false,
    minShadowPassed: rec.minShadowPassed !== false,
    errorGuardrailMaxRate,
  };
}

/**
 * Parses untrusted release config JSON into a safe ReleaseConfig.
 * Invalid or missing fields fall back to ML disabled, pilot disabled, and Policy A.
 */
export function parseReleaseConfig(raw: unknown): ReleaseConfig {
  if (!raw || typeof raw !== "object") {
    return {
      ...DEFAULT_RELEASE_CONFIG,
      pilot: { ...DEFAULT_PILOT_CONFIG },
    };
  }
  const record = raw as Record<string, unknown>;
  const killSwitch = record.killSwitch === true;
  const mlEnabled = !killSwitch && record.mlEnabled === true;
  const rawDefault =
    typeof record.publicDefaultPolicy === "string"
      ? record.publicDefaultPolicy.trim().toLowerCase()
      : "";
  let publicDefaultPolicy: PolicyId =
    isPolicyId(rawDefault) && rawDefault !== "lowest" ? rawDefault : DEFAULT_POLICY;
  if (publicDefaultPolicy === "c" && !mlEnabled) {
    publicDefaultPolicy = DEFAULT_POLICY;
  }
  const pilot = parsePilotConfig(record.pilot, mlEnabled, killSwitch);
  return { publicDefaultPolicy, mlEnabled, killSwitch, pilot };
}

export interface LoadReleaseConfigOptions {
  url?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Fetches /release-config.json with a short timeout so playback never hangs.
 * On network error, non-2xx status, or invalid JSON, defaults to ML disabled.
 */
export async function loadReleaseConfig(
  options: LoadReleaseConfigOptions = {},
): Promise<ReleaseConfig> {
  const url = options.url ?? RELEASE_CONFIG_URL;
  const fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? 500;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;
    const timeoutPromise = new Promise<null>((resolve) => {
      timer = setTimeout(
        () => {
          controller?.abort();
          resolve(null);
        },
        Math.max(0, timeoutMs),
      );
    });
    const fetchInit: RequestInit = controller
      ? { cache: "no-store", signal: controller.signal }
      : { cache: "no-store" };
    const fetchPromise = fetchFn(url, fetchInit).then(async (response) => {
      if (!response.ok) {
        return null;
      }
      return (await response.json()) as unknown;
    });
    const data = await Promise.race([fetchPromise, timeoutPromise]);
    return parseReleaseConfig(data);
  } catch {
    return {
      ...DEFAULT_RELEASE_CONFIG,
      pilot: { ...DEFAULT_PILOT_CONFIG },
    };
  } finally {
    clearTimeout(timer);
  }
}

function parseMlQueryOverride(search: string): boolean | null {
  const raw = new URLSearchParams(search).get("ml");
  if (raw === null) {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "1" || normalized === "true") {
    return true;
  }
  if (normalized === "0" || normalized === "false") {
    return false;
  }
  return null;
}

/**
 * Resolves the effective playback policy from URL parameters and release config.
 *
 * - Public visits without ?policy= use config.publicDefaultPolicy (Policy A until
 *   benchmark gates pass).
 * - When config.killSwitch is true, ML is disabled globally even if ?ml=1 is passed.
 * - When config.mlEnabled is false, ?policy=c falls back to Policy A unless the
 *   explicit non-public lab override ?ml=1 is passed (and killSwitch is false).
 * - ?ml=0 forces ML off even when config.mlEnabled is true.
 */
export function resolveEffectivePolicy(
  search: string,
  config: ReleaseConfig,
): ResolvedPolicy {
  const selection = selectPolicy(search);
  const hasPolicyParam = new URLSearchParams(search).has("policy");
  const requestedPolicy =
    hasPolicyParam && selection.ignoredValue === null ? selection.policy : null;
  const targetPolicy = requestedPolicy ?? config.publicDefaultPolicy;
  const mlQuery = parseMlQueryOverride(search);

  if (targetPolicy !== "c") {
    return {
      requestedPolicy,
      effectivePolicy: targetPolicy,
      mlActive: false,
      disabledReason: null,
      ignoredValue: selection.ignoredValue,
    };
  }

  if (config.killSwitch) {
    return {
      requestedPolicy,
      effectivePolicy: DEFAULT_POLICY,
      mlActive: false,
      disabledReason: "kill_switch",
      ignoredValue: selection.ignoredValue,
    };
  }

  if (mlQuery === false) {
    return {
      requestedPolicy,
      effectivePolicy: DEFAULT_POLICY,
      mlActive: false,
      disabledReason: "query_disabled",
      ignoredValue: selection.ignoredValue,
    };
  }

  if (!config.mlEnabled && mlQuery !== true) {
    return {
      requestedPolicy,
      effectivePolicy: DEFAULT_POLICY,
      mlActive: false,
      disabledReason: "ml_disabled",
      ignoredValue: selection.ignoredValue,
    };
  }

  return {
    requestedPolicy,
    effectivePolicy: "c",
    mlActive: true,
    disabledReason: null,
    ignoredValue: selection.ignoredValue,
  };
}
