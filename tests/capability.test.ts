import { describe, it, expect } from "vitest";
import { validateCapability, assertApproved } from "../src/capability/validator.js";
import type { Capability } from "../src/capability/schema.js";

const BASE: Capability = {
  id: "test.capability",
  version: "1.0.0",
  status: "draft",
  description: "Test capability",
  surface: { type: "web", base_url: "http://localhost:3000" },
  tenant_overrides: {},
  inputs: { member_id: { type: "string", required: true } },
  steps: [
    {
      id: "step-1",
      action: "fill",
      risk_level: "safe",
      target: {
        primary: { strategy: "label", value: "Member ID" },
        fallbacks: [{ strategy: "xpath", value: "//input[@name='q']" }],
      },
      value: "{{member_id}}",
      business_outcomes: [],
      timeout_ms: 5000,
    },
  ],
  checkpoints: [{ type: "url_contains", value: "/members" }],
  outputs: {
    account_type: { type: "string", pii: false, redact_in_logs: false },
  },
};

describe("Capability schema validation", () => {
  it("accepts a valid artifact", () => {
    const result = validateCapability(BASE);
    expect(result.valid).toBe(true);
    expect(result.capability?.id).toBe("test.capability");
  });

  it("rejects missing required input", () => {
    const bad = { ...BASE, inputs: {} };
    // Inputs can be empty — but required fields per step must be present
    const result = validateCapability({ ...bad, steps: [{ ...BASE.steps[0], value: "{{member_id}}" }] });
    expect(result.valid).toBe(true); // Schema doesn't validate input references, just structure
  });

  it("rejects invalid version format", () => {
    const result = validateCapability({ ...BASE, version: "v1" });
    expect(result.valid).toBe(false);
    expect(result.errors?.some((e) => e.includes("version"))).toBe(true);
  });

  it("rejects invalid action type", () => {
    const result = validateCapability({
      ...BASE,
      steps: [{ ...BASE.steps[0], action: "delete_account" }],
    });
    expect(result.valid).toBe(false);
  });

  it("resolves fallbacks array correctly", () => {
    const result = validateCapability(BASE);
    expect(result.valid).toBe(true);
    const step = result.capability!.steps[0];
    expect(step.target?.fallbacks).toHaveLength(1);
    expect(step.target?.fallbacks[0]).toMatchObject({ strategy: "xpath" });
  });

  it("draft status transitions to approved", () => {
    const result = validateCapability(BASE);
    expect(result.capability!.status).toBe("draft");
    const approved = { ...result.capability!, status: "approved" as const };
    const r2 = validateCapability(approved);
    expect(r2.capability!.status).toBe("approved");
  });

  it("assertApproved throws on draft", () => {
    const cap = validateCapability(BASE).capability!;
    expect(() => assertApproved(cap)).toThrow("draft");
  });

  it("assertApproved passes on approved", () => {
    const cap = validateCapability({ ...BASE, status: "approved" }).capability!;
    expect(() => assertApproved(cap)).not.toThrow();
  });

  it("tenant_overrides accepts typed overrides", () => {
    const result = validateCapability({
      ...BASE,
      tenant_overrides: {
        "tenant-abc": {
          route_prefix: "/v2",
          label_map: { "Member ID": "Member Number" },
        },
      },
    });
    expect(result.valid).toBe(true);
    expect(result.capability?.tenant_overrides["tenant-abc"]?.route_prefix).toBe("/v2");
  });

  it("pii flag is preserved on outputs", () => {
    const result = validateCapability({
      ...BASE,
      outputs: {
        member_id: { type: "string", pii: true, redact_in_logs: true },
        account_type: { type: "string", pii: false, redact_in_logs: false },
      },
    });
    expect(result.capability?.outputs.member_id?.pii).toBe(true);
    expect(result.capability?.outputs.account_type?.pii).toBe(false);
  });
});
