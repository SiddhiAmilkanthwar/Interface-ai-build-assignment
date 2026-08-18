import { describe, it, expect } from "vitest";
import { PolicyEnforcer, DEFAULT_POLICY } from "../src/safety/policy.js";
import type { Capability, Step } from "../src/capability/schema.js";

const policy = new PolicyEnforcer(DEFAULT_POLICY);

describe("Safety policy — domain allowlist", () => {
  it("allows localhost", () => {
    expect(policy.checkDomain("http://localhost:3000/login").allowed).toBe(true);
  });

  it("allows 127.0.0.1", () => {
    expect(policy.checkDomain("http://127.0.0.1:3000").allowed).toBe(true);
  });

  it("blocks external domains", () => {
    const result = policy.checkDomain("https://evil.com/steal");
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain("not in the allowlist");
  });

  it("blocks bank production domains (not on allowlist)", () => {
    expect(policy.checkDomain("https://mybank.com/admin").allowed).toBe(false);
  });
});

describe("Safety policy — action allowlist", () => {
  it("allows click, fill, navigate, extract", () => {
    expect(policy.checkAction("click").allowed).toBe(true);
    expect(policy.checkAction("fill").allowed).toBe(true);
    expect(policy.checkAction("navigate").allowed).toBe(true);
    expect(policy.checkAction("extract").allowed).toBe(true);
  });

  it("blocks delete_account", () => {
    const result = policy.checkAction("delete_account");
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain("explicitly blocked");
  });

  it("blocks transfer_money", () => {
    expect(policy.checkAction("transfer_money").allowed).toBe(false);
  });

  it("blocks unknown actions not in allowlist", () => {
    expect(policy.checkAction("exec_sql").allowed).toBe(false);
  });
});

describe("Safety policy — risk level", () => {
  const safeStep: Step = {
    id: "step-safe",
    action: "click",
    risk_level: "safe",
    business_outcomes: [],
    timeout_ms: 5000,
    target: { primary: { strategy: "text", value: "Search" }, fallbacks: [] },
  };

  const riskyStep: Step = {
    id: "step-risky",
    action: "click",
    risk_level: "risky",
    business_outcomes: [],
    timeout_ms: 5000,
    target: { primary: { strategy: "role", role: "button", name: "Open Servicing" }, fallbacks: [] },
  };

  it("safe steps do not require confirmation", () => {
    expect(policy.requiresConfirmation(safeStep)).toBe(false);
  });

  it("risky steps require confirmation", () => {
    expect(policy.requiresConfirmation(riskyStep)).toBe(true);
  });
});

describe("Safety policy — PII redaction", () => {
  it("redacts passwords from strings", () => {
    const input = 'Sending request with password: "secret123"';
    const result = policy.redact(input);
    expect(result).not.toContain("secret123");
    expect(result).toContain("[REDACTED]");
  });

  it("redacts tokens", () => {
    const input = 'Authorization: token abc123xyz';
    const result = policy.redact(input);
    expect(result).not.toContain("abc123xyz");
  });

  it("redacts credit card numbers", () => {
    const input = "Card: 4111 1111 1111 1111";
    const result = policy.redact(input);
    expect(result).not.toContain("4111 1111 1111 1111");
    expect(result).toContain("[CARD-REDACTED]");
  });

  it("redacts SSNs", () => {
    const input = "SSN: 123-45-6789";
    const result = policy.redact(input);
    expect(result).toContain("[SSN-REDACTED]");
  });

  it("redacts pii-flagged outputs", () => {
    const outputs = { member_id: "12345", account_type: "SAVINGS" };
    const schema = {
      member_id: { type: "string" as const, pii: true, redact_in_logs: true },
      account_type: { type: "string" as const, pii: false, redact_in_logs: false },
    };
    const redacted = policy.redactOutputs(outputs, schema);
    expect(redacted.member_id).toBe("[REDACTED]");
    expect(redacted.account_type).toBe("SAVINGS");
  });
});

describe("Safety policy — capability pre-flight", () => {
  it("flags external base_url", () => {
    const cap = {
      surface: { type: "web" as const, base_url: "https://external.com" },
      steps: [],
    } as unknown as Capability;
    const violations = policy.validateCapabilityPolicy(cap);
    expect(violations.length).toBeGreaterThan(0);
  });

  it("passes localhost capability", () => {
    const cap = {
      surface: { type: "web" as const, base_url: "http://localhost:3000" },
      steps: [
        {
          id: "s1",
          action: "click",
          risk_level: "safe" as const,
          business_outcomes: [],
          timeout_ms: 5000,
        },
      ],
    } as unknown as Capability;
    const violations = policy.validateCapabilityPolicy(cap);
    expect(violations).toHaveLength(0);
  });
});
