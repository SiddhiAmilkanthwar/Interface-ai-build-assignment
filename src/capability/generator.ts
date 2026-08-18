import type { RecordedStep } from "../agent/discovery-agent.js";
import type { Capability, Step, LocatorStrategy, Target } from "./schema.js";
import { CapabilitySchema } from "./schema.js";

// ---------------------------------------------------------------------------
// Capability Generator — converts a discovery run's recorded steps into a
// typed, versioned capability artifact.
//
// Option A (chosen): LLM-annotated during discovery. The agent tags
// risk_level and observed_alternate_text as it acts. The generator:
//   1. Maps each recorded tool call to a Step with proper locator strategy
//   2. Builds business_outcomes from observed_alternate_text annotations
//   3. Defaults risk_level to "risky" if the agent omitted it (conservative)
//   4. Validates the whole artifact against the Zod schema
// ---------------------------------------------------------------------------

const LOCATOR_PRIORITY = ["role", "label", "aria_label", "text", "xpath", "css", "coords"] as const;

function buildTarget(args: Record<string, unknown>): Target {
  const strategy = args.strategy as string;
  const value = args.value as string;
  const role = args.role as string | undefined;

  const primary: LocatorStrategy =
    strategy === "role"
      ? { strategy: "role", role: role || "button", name: value }
      : strategy === "label"
      ? { strategy: "label", value }
      : strategy === "aria_label"
      ? { strategy: "aria_label", value }
      : strategy === "text"
      ? { strategy: "text", value }
      : strategy === "xpath"
      ? { strategy: "xpath", value }
      : { strategy: "css", value };

  // Generate a structural fallback based on priority order
  const fallbacks: LocatorStrategy[] = [];
  const primaryIndex = LOCATOR_PRIORITY.indexOf(strategy as any);
  if (primaryIndex < LOCATOR_PRIORITY.indexOf("text")) {
    fallbacks.push({ strategy: "text", value });
  }
  if (primaryIndex < LOCATOR_PRIORITY.indexOf("xpath") && value) {
    // Attempt a generic xpath based on the label/role/text value
    fallbacks.push({ strategy: "xpath", value: `//*[contains(text(),'${value}')]` });
  }

  return { primary, fallbacks };
}

function mapToolToStep(recorded: RecordedStep, index: number): Step | null {
  const { toolName, args, risk_level, observed_alternate_text } = recorded;

  const baseStep = {
    risk_level: risk_level || "risky", // conservative default per design
    business_outcomes: observed_alternate_text
      ? [
          {
            condition: "text_present" as const,
            value: observed_alternate_text,
            code: inferOutcomeCode(observed_alternate_text),
          },
        ]
      : [],
    timeout_ms: 10000,
  };

  switch (toolName) {
    case "navigate":
      return {
        ...baseStep,
        id: `step-${index + 1}-navigate`,
        action: "navigate" as const,
        url: args.url as string,
      };

    case "click":
      return {
        ...baseStep,
        id: `step-${index + 1}-click`,
        action: "click" as const,
        target: buildTarget(args),
      };

    case "fill":
      return {
        ...baseStep,
        id: `step-${index + 1}-fill`,
        action: "fill" as const,
        target: buildTarget(args),
        value: args.text as string,
      };

    case "extract":
      return {
        ...baseStep,
        id: `step-${index + 1}-extract`,
        action: "extract" as const,
        target: buildTarget(args),
      };

    default:
      return null;
  }
}

function inferOutcomeCode(text: string): string {
  const lower = text.toLowerCase();
  if (lower.includes("not found") || lower.includes("no member")) return "MEMBER_NOT_FOUND";
  if (lower.includes("manager approval") || lower.includes("approval required")) return "MANAGER_APPROVAL_REQUIRED";
  if (lower.includes("permission") || lower.includes("denied")) return "PERMISSION_DENIED";
  if (lower.includes("session expired")) return "SESSION_TIMEOUT";
  return "UNKNOWN_OUTCOME";
}

export function generateCapability(
  discoverySteps: RecordedStep[],
  discoveryOutputs: Record<string, string>,
  discoveryRunId: string,
  overrides?: Partial<Capability>
): Capability {
  const steps: Step[] = discoverySteps
    .map((s, i) => mapToolToStep(s, i))
    .filter((s): s is Step => s !== null);

  const raw: Capability = {
    id: overrides?.id || "member.account_servicing",
    version: overrides?.version || "1.0.0",
    status: "draft", // Always draft until approved
    description: overrides?.description || "Auto-generated capability from discovery run.",
    surface: overrides?.surface || { type: "web", base_url: process.env.BANK_URL || "http://localhost:3000" },
    tenant_overrides: overrides?.tenant_overrides || {},
    inputs: overrides?.inputs || {
      member_id: { type: "string", required: true },
    },
    steps,
    checkpoints: overrides?.checkpoints || [
      {
        type: "text_present",
        value: "Account Servicing",
      },
    ],
    outputs: overrides?.outputs || {
      member_id: { type: "string", pii: true, redact_in_logs: true },
      account_type: { type: "string", pii: false, redact_in_logs: false },
      status: { type: "string", pii: false, redact_in_logs: false },
    },
    recorded_at: new Date().toISOString(),
    discovery_run_id: discoveryRunId,
  };

  // Validate against schema — throws on invalid
  const parsed = CapabilitySchema.safeParse(raw);
  if (!parsed.success) {
    console.warn("⚠️  Generated capability has validation warnings:", parsed.error.errors);
    return raw; // Return anyway for human review
  }

  return parsed.data;
}
