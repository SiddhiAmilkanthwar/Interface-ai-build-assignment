import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PlaywrightAdapter } from "../src/surface/playwright-adapter.js";
import { ReplayEngine } from "../src/replay/replay-engine.js";
import { validateCapability, assertApproved } from "../src/capability/validator.js";
import fs from "fs";
import path from "path";

// ---------------------------------------------------------------------------
// Integration tests — run the full replay against the live LegacyBank server.
// Requires LegacyBank to be running on localhost:3000 before these tests run.
// Run: `npm run dev` in a separate terminal first, or use the CI setup.
// ---------------------------------------------------------------------------

const CAPABILITY_PATH = path.join(process.cwd(), "capabilities/member-account-servicing.v1.json");
const BANK_URL = process.env.BANK_URL || "http://localhost:3000";

function loadCapability() {
  const raw = JSON.parse(fs.readFileSync(CAPABILITY_PATH, "utf8"));
  const result = validateCapability(raw);
  if (!result.valid || !result.capability) throw new Error("Invalid capability: " + result.errors?.join(", "));
  return result.capability;
}

function isServerRunning(): Promise<boolean> {
  return fetch(BANK_URL + "/login")
    .then(() => true)
    .catch(() => false);
}

describe("Integration — full replay against LegacyBank", () => {
  let serverAvailable = false;

  beforeAll(async () => {
    serverAvailable = await isServerRunning();
    if (!serverAvailable) {
      console.warn(`⚠️  LegacyBank not running at ${BANK_URL}. Skipping integration tests.`);
      console.warn(`   Start it with: npm run dev`);
    }
  });

  it("capability artifact is valid and approved", () => {
    const cap = loadCapability();
    expect(cap.status).toBe("approved");
    expect(cap.steps.length).toBeGreaterThan(0);
    expect(cap.inputs.member_id).toBeDefined();
  });

  it("replay member 67890 → success (LLM calls = 0)", async () => {
    if (!serverAvailable) return;

    const cap = loadCapability();
    const adapter = new PlaywrightAdapter(false);
    await adapter.launch();
    await adapter.navigate(BANK_URL);

    try {
      const engine = new ReplayEngine(adapter, {
        inputs: { member_id: "67890" },
        evidenceDir: "evidence/replay-success",
      });

      process.env.AUTO_RESUME = "true"; // No interactive prompts in tests
      const result = await engine.run(cap);

      expect(result.llmCalls).toBe(0); // THE critical assertion
      expect(result.status).toBe("success");
      expect((result as any).outputs).toBeDefined();

    } finally {
      await adapter.close();
    }
  }, 60_000);

  it("replay member 99999 → MEMBER_NOT_FOUND business outcome (LLM calls = 0)", async () => {
    if (!serverAvailable) return;

    const cap = loadCapability();
    const adapter = new PlaywrightAdapter(false);
    await adapter.launch();
    await adapter.navigate(BANK_URL);

    try {
      const engine = new ReplayEngine(adapter, {
        inputs: { member_id: "99999" },
        evidenceDir: "evidence/replay-business-outcome",
      });

      process.env.AUTO_RESUME = "true";
      const result = await engine.run(cap);

      expect(result.llmCalls).toBe(0);
      expect(result.status).toBe("business_outcome");
      expect((result as any).code).toBe("MEMBER_NOT_FOUND");

    } finally {
      await adapter.close();
    }
  }, 60_000);

  it("5× determinism — same result every time (LLM calls = 0 on all runs)", async () => {
    if (!serverAvailable) return;

    const cap = loadCapability();
    const results = [];

    for (let i = 0; i < 5; i++) {
      const adapter = new PlaywrightAdapter(false);
      await adapter.launch();
      await adapter.navigate(BANK_URL);

      try {
        const engine = new ReplayEngine(adapter, {
          inputs: { member_id: "67890" },
          evidenceDir: `evidence/determinism-run-${i + 1}`,
        });

        process.env.AUTO_RESUME = "true";
        const result = await engine.run(cap);
        results.push({ status: result.status, llmCalls: result.llmCalls });
      } finally {
        await adapter.close();
      }
    }

    // All 5 runs: success + 0 LLM calls
    for (const r of results) {
      expect(r.llmCalls).toBe(0);
      expect(r.status).toBe("success");
    }
  }, 300_000);
});
