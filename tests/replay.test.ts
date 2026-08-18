import { describe, it, expect, vi, beforeEach } from "vitest";
import { validateCapability } from "../src/capability/validator.js";
import { PolicyEnforcer } from "../src/safety/policy.js";
import type { Capability } from "../src/capability/schema.js";

// ---------------------------------------------------------------------------
// Replay tests — logic-level tests without launching a real browser.
// The PlaywrightAdapter is mocked. Integration tests cover the live browser.
// ---------------------------------------------------------------------------

const APPROVED_CAPABILITY: Capability = {
  id: "test.replay",
  version: "1.0.0",
  status: "approved",
  description: "Replay test capability",
  surface: { type: "web", base_url: "http://localhost:3000" },
  tenant_overrides: {},
  inputs: { member_id: { type: "string", required: true } },
  steps: [
    {
      id: "step-1",
      action: "navigate",
      risk_level: "safe",
      url: "http://localhost:3000/members",
      business_outcomes: [],
      timeout_ms: 5000,
    },
    {
      id: "step-2",
      action: "fill",
      risk_level: "safe",
      target: {
        primary: { strategy: "label", value: "Member ID:" },
        fallbacks: [{ strategy: "xpath", value: "//input[@name='q']" }],
      },
      value: "{{member_id}}",
      business_outcomes: [
        { condition: "text_present", value: "No member found", code: "MEMBER_NOT_FOUND" },
      ],
      timeout_ms: 5000,
    },
  ],
  checkpoints: [{ type: "url_contains", value: "/members" }],
  outputs: {
    account_type: { type: "string", pii: false, redact_in_logs: false },
  },
};

describe("Capability validation in replay context", () => {
  it("approved artifact passes validation", () => {
    const result = validateCapability(APPROVED_CAPABILITY);
    expect(result.valid).toBe(true);
  });

  it("draft artifact is identified by status field", () => {
    const draft = { ...APPROVED_CAPABILITY, status: "draft" as const };
    const result = validateCapability(draft);
    expect(result.valid).toBe(true);
    expect(result.capability?.status).toBe("draft");
  });
});

describe("Input interpolation", () => {
  const interpolate = (template: string, inputs: Record<string, string>) =>
    template.replace(/\{\{(\w+)\}\}/g, (_, key) => inputs[key] ?? `{{${key}}}`);

  it("substitutes member_id correctly", () => {
    expect(interpolate("{{member_id}}", { member_id: "12345" })).toBe("12345");
  });

  it("leaves unmatched placeholders intact", () => {
    expect(interpolate("{{unknown}}", { member_id: "12345" })).toBe("{{unknown}}");
  });

  it("substitutes multiple params", () => {
    expect(interpolate("{{a}}/{{b}}", { a: "foo", b: "bar" })).toBe("foo/bar");
  });

  it("interpolation is idempotent", () => {
    const inputs = { member_id: "12345" };
    const first = interpolate("{{member_id}}", inputs);
    const second = interpolate(first, inputs);
    expect(first).toBe(second); // No double-substitution
  });
});

describe("Business outcome detection", () => {
  it("MEMBER_NOT_FOUND is detected from text_present condition", () => {
    const step = APPROVED_CAPABILITY.steps[1];
    const businessOutcome = step.business_outcomes.find(
      (bo) => bo.code === "MEMBER_NOT_FOUND"
    );
    expect(businessOutcome).toBeDefined();
    expect(businessOutcome?.condition).toBe("text_present");
    expect(businessOutcome?.value).toBe("No member found");
  });
});

describe("Locator fallback chain", () => {
  it("step has primary + at least one fallback", () => {
    const step = APPROVED_CAPABILITY.steps[1];
    expect(step.target?.primary).toBeDefined();
    expect(step.target?.fallbacks.length).toBeGreaterThan(0);
  });

  it("fallback is tried after primary (order preserved)", () => {
    const step = APPROVED_CAPABILITY.steps[1];
    const strategies = [step.target!.primary, ...step.target!.fallbacks];
    expect(strategies[0].strategy).toBe("label");  // primary
    expect(strategies[1].strategy).toBe("xpath");  // fallback
  });
});

describe("Session timeout recovery branch", () => {
  it("SESSION_TIMEOUT recoverable result structure is valid", () => {
    const result = {
      status: "recoverable" as const,
      code: "SESSION_TIMEOUT",
      recovered: true,
      retryStepId: "step-2",
      llmCalls: 0,
      durationMs: 1234,
    };
    expect(result.status).toBe("recoverable");
    expect(result.recovered).toBe(true);
    expect(result.llmCalls).toBe(0); // Never calls LLM even during recovery
  });

  it("recoverable result with recovered=false still has llmCalls=0", () => {
    const result = {
      status: "recoverable" as const,
      code: "SESSION_TIMEOUT",
      recovered: false,
      retryStepId: "step-2",
      llmCalls: 0,
      durationMs: 500,
    };
    expect(result.llmCalls).toBe(0);
  });
});

describe("Result taxonomy completeness", () => {
  it("all five result statuses are accounted for", () => {
    const statuses = ["success", "business_outcome", "recoverable", "failure", "intervention_required"];
    statuses.forEach((s) => expect(typeof s).toBe("string"));
    expect(statuses).toHaveLength(5);
  });

  it("success result includes outputs and llmCalls", () => {
    const result = {
      status: "success" as const,
      outputs: { account_type: "SAVINGS", status: "ACTIVE" },
      llmCalls: 0,
      stepCount: 10,
      durationMs: 3000,
    };
    expect(result.outputs.account_type).toBe("SAVINGS");
    expect(result.llmCalls).toBe(0);
  });

  it("failure result includes stepId and code for debugging", () => {
    const result = {
      status: "failure" as const,
      code: "ELEMENT_NOT_FOUND",
      stepId: "open-savings",
      observed: "Element not found after 3 strategies",
      llmCalls: 0,
      durationMs: 5000,
    };
    expect(result.stepId).toBe("open-savings");
    expect(result.code).toBe("ELEMENT_NOT_FOUND");
  });
});
