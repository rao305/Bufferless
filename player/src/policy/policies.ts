import { STOCK_POLICY_VERSION } from "../instrumentation/types.js";

export type PolicyId = "a" | "b" | "c" | "lowest";

export const POLICY_B_VERSION = "policy-b-throughput-v1";
export const POLICY_C_VERSION = "policy-c-mlp-v4";
export const POLICY_LOWEST_VERSION = "policy-lowest-v1";

export const DEFAULT_POLICY: PolicyId = "a";

export interface PolicyDefinition {
  id: PolicyId;
  policyVersion: string;
  /** Custom dash.js quality rule registered for this policy, if any. */
  customRuleName: string | null;
}

export const POLICIES: Record<PolicyId, PolicyDefinition> = {
  a: { id: "a", policyVersion: STOCK_POLICY_VERSION, customRuleName: null },
  b: {
    id: "b",
    policyVersion: POLICY_B_VERSION,
    customRuleName: "BufferlessQualityRule",
  },
  c: {
    id: "c",
    policyVersion: POLICY_C_VERSION,
    customRuleName: "BufferlessQualityRule",
  },
  lowest: {
    id: "lowest",
    policyVersion: POLICY_LOWEST_VERSION,
    customRuleName: "BufferlessLowestQualityRule",
  },
};

export function isPolicyId(value: unknown): value is PolicyId {
  return value === "a" || value === "b" || value === "c" || value === "lowest";
}

export interface PolicySelection {
  policy: PolicyId;
  /** The raw ?policy= value when it was present but not recognized. */
  ignoredValue: string | null;
}

/**
 * Reads the policy from a query string such as "?policy=b", "?policy=c", or
 * "?policy=lowest". The watch page defaults to policy A (stock dash.js).
 * Unknown values also fall back to A.
 */
export function selectPolicy(search: string): PolicySelection {
  const params = new URLSearchParams(search);
  const raw = params.get("policy");
  if (raw === null) {
    return { policy: DEFAULT_POLICY, ignoredValue: null };
  }
  const value = raw.trim().toLowerCase();
  if (isPolicyId(value)) {
    return { policy: value, ignoredValue: null };
  }
  return { policy: DEFAULT_POLICY, ignoredValue: raw };
}
