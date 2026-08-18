#!/usr/bin/env node
import "dotenv/config";
import { program } from "commander";
import fs from "fs";
import path from "path";
import { DiscoveryAgent } from "../agent/discovery-agent.js";
import { generateCapability } from "../capability/generator.js";

program
  .requiredOption("--goal <goal>", "Natural language goal for the agent")
  .requiredOption("--url <url>", "Starting URL of the target application")
  .option("--output <path>", "Output path for the generated capability JSON", "capabilities/generated.json")
  .option("--id <id>", "Capability ID to use", "member.account_servicing")
  .option("--version <version>", "Capability version", "1.0.0")
  .parse();

const opts = program.opts<{ goal: string; url: string; output: string; id: string; version: string }>();

console.log("=".repeat(60));
console.log("BankOps CUA — Discovery Agent");
console.log("=".repeat(60));

const agent = new DiscoveryAgent();

try {
  const result = await agent.run(opts.goal, opts.url);

  console.log("\n" + "=".repeat(60));
  if (result.success) {
    console.log("✅ Discovery run SUCCEEDED");
  } else {
    console.log("⚠️  Discovery run ended without goal_complete — review steps");
  }
  console.log(`   Steps recorded : ${result.steps.length}`);
  console.log(`   LLM calls      : ${result.llmCallCount}`);
  console.log(`   Evidence       : ${result.evidenceDir}`);
  console.log(`   Summary        : ${result.summary}`);
  console.log("=".repeat(60) + "\n");

  // Generate the capability artifact
  const capability = generateCapability(result.steps, result.outputs, result.runId, {
    id: opts.id,
    version: opts.version,
  } as any);

  // Write to output file
  const outPath = opts.output;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(capability, null, 2), "utf8");

  console.log(`📄 Capability artifact saved to: ${outPath}`);
  console.log(`   Status: ${capability.status} (run 'npm run approve' to approve it)`);
  console.log(`   Steps : ${capability.steps.length}`);

} catch (err) {
  console.error("❌ Discovery failed:", err instanceof Error ? err.message : err);
  process.exit(1);
}
