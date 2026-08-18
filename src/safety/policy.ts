import type { Step, Capability } from "../capability/schema.js";

// ---------------------------------------------------------------------------
// Safety Policy — allowlist enforcement, risk classification, PII redaction
// ---------------------------------------------------------------------------

export interface PolicyConfig {
  allowedDomains: string[];
  allowedActions: string[];
  blockedActions: string[];
  requireConfirmationForRisky: boolean;
}

export const DEFAULT_POLICY: PolicyConfig = {
  allowedDomains: ["localhost", "127.0.0.1"],
  allowedActions: ["navigate", "click", "fill", "read", "extract", "wait", "screenshot"],
  blockedActions: ["delete_account", "transfer_money", "close_account"],
  requireConfirmationForRisky: true,
};

// Patterns for secrets/PII that must never be written to logs or artifacts
const REDACT_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  { pattern: /password["\s:=]+["']?[^"'\s,}]+/gi, replacement: 'password: "[REDACTED]"' },
  { pattern: /token["\s:=]+["']?[^"'\s,}]+/gi, replacement: 'token: "[REDACTED]"' },
  { pattern: /authorization:\s*[^\s,}]+/gi, replacement: "authorization: [REDACTED]" },
  { pattern: /set-cookie:\s*[^\r\n]+/gi, replacement: "set-cookie: [REDACTED]" },
  { pattern: /\b\d{4}[- ]?\d{4}[- ]?\d{4}[- ]?\d{4}\b/g, replacement: "[CARD-REDACTED]" },
  { pattern: /\b\d{3}-\d{2}-\d{4}\b/g, replacement: "[SSN-REDACTED]" },
];

export class PolicyEnforcer {
  constructor(private config: PolicyConfig = DEFAULT_POLICY) {}

  // Check if a URL is on the allowlist
  checkDomain(url: string): { allowed: boolean; reason?: string } {
    try {
      const hostname = new URL(url).hostname;
      const allowed = this.config.allowedDomains.some(
        (d) => hostname === d || hostname.endsWith(`.${d}`)
      );
      return allowed
        ? { allowed: true }
        : { allowed: false, reason: `Domain '${hostname}' is not in the allowlist` };
    } catch {
      return { allowed: false, reason: `Invalid URL: ${url}` };
    }
  }

  // Check if an action type is permitted
  checkAction(action: string): { allowed: boolean; reason?: string } {
    if (this.config.blockedActions.includes(action)) {
      return { allowed: false, reason: `Action '${action}' is explicitly blocked by policy` };
    }
    if (!this.config.allowedActions.includes(action)) {
      return { allowed: false, reason: `Action '${action}' is not in the allowed-actions list` };
    }
    return { allowed: true };
  }

  // Evaluate a step's risk level — returns true if human confirmation is required
  requiresConfirmation(step: Step): boolean {
    return step.risk_level === "risky" && this.config.requireConfirmationForRisky;
  }

  // Validate all steps in a capability against policy before replay begins
  validateCapabilityPolicy(cap: Capability): string[] {
    const violations: string[] = [];

    if (cap.surface.base_url) {
      const domainCheck = this.checkDomain(cap.surface.base_url);
      if (!domainCheck.allowed) violations.push(`surface.base_url: ${domainCheck.reason}`);
    }

    for (const step of cap.steps) {
      const actionCheck = this.checkAction(step.action);
      if (!actionCheck.allowed) violations.push(`step '${step.id}': ${actionCheck.reason}`);

      if (step.url) {
        const urlCheck = this.checkDomain(step.url);
        if (!urlCheck.allowed) violations.push(`step '${step.id}' url: ${urlCheck.reason}`);
      }
    }

    return violations;
  }

  // Redact secrets and PII from any string before writing to logs/artifacts
  redact(text: string): string {
    let result = text;
    for (const { pattern, replacement } of REDACT_PATTERNS) {
      result = result.replace(pattern, replacement);
    }
    return result;
  }

  // Redact PII-flagged outputs before returning to callers or logging
  redactOutputs(
    outputs: Record<string, unknown>,
    schema: Record<string, { pii?: boolean; redact_in_logs?: boolean }>
  ): Record<string, unknown> {
    const redacted: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(outputs)) {
      const def = schema[key];
      redacted[key] = def?.redact_in_logs ? "[REDACTED]" : value;
    }
    return redacted;
  }
}
