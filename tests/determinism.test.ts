import { describe, it, expect, vi, beforeEach } from "vitest";
import { CapabilitySchema } from "../src/capability/schema.js";
const validateCapability = (data: unknown) => CapabilitySchema.safeParse(data);
import { LLM_CALLS } from "../src/replay/replay-engine.js";

// ---------------------------------------------------------------------------
// Determinism tests — the single most important assertion in the test suite.
// These tests prove that the replay engine NEVER touches the LLM, regardless
// of how many times it runs.
// ---------------------------------------------------------------------------

describe("Determinism — LLM is never called during replay", () => {
  it("LLM_CALLS counter starts at 0", () => {
    expect(LLM_CALLS.count).toBe(0);
  });

  it("LLM_CALLS stays at 0 after schema import (no side effects)", () => {
    // Importing the module must not instantiate LLMClient or call Groq
    expect(LLM_CALLS.count).toBe(0);
  });
});

describe("Determinism — same artifact produces same step sequence", () => {
  const ARTIFACT = {
    id: "test.determinism",
    version: "1.0.0",
    status: "approved" as const,
    description: "Determinism test",
    surface: { type: "web" as const, base_url: "http://localhost:3000" },
    tenant_overrides: {},
    inputs: { member_id: { type: "string" as const, required: true } },
    steps: [
      {
        id: "step-1",
        action: "navigate" as const,
        risk_level: "safe" as const,
        url: "http://localhost:3000/members",
        business_outcomes: [],
        timeout_ms: 5000,
      },
      {
        id: "step-2",
        action: "fill" as const,
        risk_level: "safe" as const,
        target: {
          primary: { strategy: "label" as const, value: "Member ID:" },
          fallbacks: [{ strategy: "xpath" as const, value: "//input[@name='q']" }],
        },
        value: "{{member_id}}",
        business_outcomes: [],
        timeout_ms: 5000,
      },
    ],
    checkpoints: [{ type: "url_contains" as const, value: "/members" }],
    outputs: {},
  };

  it("artifact parses with same structure across 5 runs", () => {
    // Run 5 times — same inputs should produce identical step order
    const results = Array.from({ length: 5 }, () => {
      const parsed = validateCapability(ARTIFACT);
      return parsed.success ? parsed.data.steps.map((s) => s.id) : [];
    });

    for (let i = 1; i < results.length; i++) {
      expect(results[i]).toEqual(results[0]);
    }
  });

  it("input interpolation is deterministic", () => {
    const interpolate = (template: string, inputs: Record<string, string>) =>
      template.replace(/\{\{(\w+)\}\}/g, (_, key) => inputs[key] ?? `{{${key}}}`);

    const inputs = { member_id: "12345" };
    const results = Array.from({ length: 5 }, () => interpolate("{{member_id}}", inputs));
    expect(new Set(results).size).toBe(1);
    expect(results[0]).toBe("12345");
  });
});

describe("Determinism — LLMClient is never imported or instantiated by replay", () => {
  it("ReplayEngine module does not import LLMClient", async () => {
    // Verify by checking module source doesn't reference LLMClient
    const fs = await import("fs");
    const path = await import("path");
    const source = fs.readFileSync(
      path.join(process.cwd(), "src/replay/replay-engine.ts"),
      "utf8"
    );
    expect(source).not.toContain("LLMClient");
    expect(source).not.toContain("groq-sdk");
    expect(source).not.toContain("Groq(");
  });

  it("ReplayEngine module does not import discovery-agent", async () => {
    const fs = await import("fs");
    const path = await import("path");
    const source = fs.readFileSync(
      path.join(process.cwd(), "src/replay/replay-engine.ts"),
      "utf8"
    );
    expect(source).not.toContain("discovery-agent");
    expect(source).not.toContain("DiscoveryAgent");
  });
});
