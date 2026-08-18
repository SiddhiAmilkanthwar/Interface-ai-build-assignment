#!/usr/bin/env node
import "dotenv/config";
import { program } from "commander";
import fs from "fs";
import { validateCapability } from "../capability/validator.js";

program
  .requiredOption("--capability <id>", "Capability ID@version, e.g. member.account_servicing@1.0.0")
  .option("--capability-file <path>", "Direct path to the capability JSON file")
  .parse();

const opts = program.opts<{ capability: string; capabilityFile?: string }>();

let capabilityPath: string;
if (opts.capabilityFile) {
  capabilityPath = opts.capabilityFile;
} else {
  const [id] = opts.capability.split("@");
  capabilityPath = `capabilities/${id.replace(/\./g, "-")}.v1.json`;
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
  console.error("❌ Cannot approve — capability fails schema validation:");
  validation.errors?.forEach((e) => console.error(`   ${e}`));
  process.exit(1);
}

const capability = validation.capability;

if (capability.status === "approved") {
  console.log(`ℹ️  Capability '${capability.id}@${capability.version}' is already approved.`);
  process.exit(0);
}

// Flip to approved
const updated = { ...capability, status: "approved" };
fs.writeFileSync(capabilityPath, JSON.stringify(updated, null, 2), "utf8");

console.log("=".repeat(60));
console.log(`✅ Approved: ${capability.id}@${capability.version}`);
console.log(`   File  : ${capabilityPath}`);
console.log(`   Steps : ${capability.steps.length}`);
console.log("   Replay is now unblocked.");
console.log("=".repeat(60));
