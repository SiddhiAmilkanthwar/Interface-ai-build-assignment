#!/usr/bin/env node
import "dotenv/config";
import { program } from "commander";
import fs from "fs";
import { PlaywrightAdapter } from "../surface/playwright-adapter.js";
import { ReplayEngine } from "../replay/replay-engine.js";
import { validateCapability, assertApproved } from "../capability/validator.js";

program
  .requiredOption("--capability <id>", "Capability ID and version, e.g. member.account_servicing@1.0.0")
  .option("--member-id <id>", "Member ID input parameter")
  .option("--params <json>", "Additional input parameters as JSON string")
  .option("--capability-file <path>", "Path to capability JSON file (overrides --capability lookup)")
  .option("--tenant <id>", "Tenant ID for override resolution")
  .option("--headed", "Run browser in headed mode", false)
  .option("--allow-draft", "Allow replay of draft capabilities (for testing)", false)
  .parse();

const opts = program.opts<{
  capability: string;
  memberId?: string;
  params?: string;
  capabilityFile?: string;
  tenant?: string;
  headed: boolean;
  allowDraft: boolean;
}>();

console.log("=".repeat(60));
console.log("BankOps CUA — Deterministic Replay");
console.log("=".repeat(60));

// Resolve capability file path
let capabilityPath: string;
if (opts.capabilityFile) {
  capabilityPath = opts.capabilityFile;
} else {
  const [id] = opts.capability.split("@");
  capabilityPath = `capabilities/${id.replace(/\./g, "-")}.v1.json`;

  // Also try the generated path
  if (!fs.existsSync(capabilityPath)) {
    capabilityPath = "capabilities/generated.json";
  }
}

if (!fs.existsSync(capabilityPath)) {
  console.error(`❌ Capability file not found: ${capabilityPath}`);
  process.exit(1);
}

const raw = JSON.parse(fs.readFileSync(capabilityPath, "utf8"));
const validation = validateCapability(raw);

if (!validation.valid || !validation.capability) {
  console.error("❌ Invalid capability artifact:");
  validation.errors?.forEach((e) => console.error(`   ${e}`));
  process.exit(1);
}

const capability = validation.capability;

// Draft gate — replay refuses to run draft capabilities in production
if (!opts.allowDraft) {
  try {
    assertApproved(capability);
  } catch (err) {
    console.error(`❌ ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  }
}

// Build inputs
const inputs: Record<string, string> = {};
if (opts.memberId) inputs.member_id = opts.memberId;
if (opts.params) {
  try {
    Object.assign(inputs, JSON.parse(opts.params));
  } catch {
    console.error("❌ Invalid --params JSON");
    process.exit(1);
  }
}

console.log(`   Capability : ${capability.id}@${capability.version}`);
console.log(`   Status     : ${capability.status}`);
console.log(`   Inputs     : ${JSON.stringify(inputs)}`);
console.log(`   Tenant     : ${opts.tenant || "default"}`);
console.log("=".repeat(60) + "\n");

const adapter = new PlaywrightAdapter(opts.headed);

try {
  await adapter.launch();
  await adapter.navigate(capability.surface.base_url || process.env.BANK_URL || "http://localhost:3000");

  const engine = new ReplayEngine(adapter, {
    inputs,
    evidenceDir: `evidence/replay`,
    tenantId: opts.tenant,
    onStep: (index, total, stepId, action) => {
      const label = `[${index}/${total}] ${stepId} (${action})`;
      console.log(`  ${label.padEnd(50)} ✓`);
    },
  });

  const result = await engine.run(capability);

  console.log("\n" + "=".repeat(60));
  console.log(`Result: ${result.status.toUpperCase()}`);
  console.log(`LLM calls: ${result.llmCalls} (must be 0)`);
  console.log(`Duration : ${result.durationMs}ms`);

  switch (result.status) {
    case "success":
      console.log("✅ SUCCESS");
      console.log("   Outputs:", JSON.stringify(result.outputs, null, 2));
      break;
    case "business_outcome":
      console.log(`📋 BUSINESS OUTCOME: ${result.code}`);
      console.log(`   Step: ${result.stepId}`);
      break;
    case "recoverable":
      console.log(`🔄 RECOVERABLE: ${result.code} (recovered: ${result.recovered})`);
      break;
    case "failure":
      console.log(`❌ FAILURE: ${result.code}`);
      console.log(`   Step    : ${result.stepId}`);
      console.log(`   Observed: ${result.observed}`);
      if (result.screenshotPath) console.log(`   Screenshot: ${result.screenshotPath}`);
      process.exitCode = 1;
      break;
    case "intervention_required":
      console.log(`🔴 INTERVENTION REQUIRED: ${result.code}`);
      console.log(`   Step  : ${result.stepId}`);
      console.log(`   Reason: ${result.reason}`);
      break;
  }
  console.log("=".repeat(60));

} finally {
  await adapter.close();
}
