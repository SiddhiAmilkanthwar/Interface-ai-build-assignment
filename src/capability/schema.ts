import { z } from "zod";

// ---------------------------------------------------------------------------
// Locator strategies — ordered by robustness (role → label → text → structural → css → coords)
// ---------------------------------------------------------------------------
export const LocatorStrategySchema = z.discriminatedUnion("strategy", [
  z.object({ strategy: z.literal("role"), role: z.string(), name: z.string() }),
  z.object({ strategy: z.literal("label"), value: z.string() }),
  z.object({ strategy: z.literal("aria_label"), value: z.string() }),
  z.object({ strategy: z.literal("text"), value: z.string() }),
  z.object({ strategy: z.literal("xpath"), value: z.string() }),
  z.object({ strategy: z.literal("css"), value: z.string() }),
  z.object({ strategy: z.literal("coords"), x: z.number(), y: z.number() }),
]);
export type LocatorStrategy = z.infer<typeof LocatorStrategySchema>;

export const TargetSchema = z.object({
  primary: LocatorStrategySchema,
  fallbacks: z.array(LocatorStrategySchema).default([]),
});
export type Target = z.infer<typeof TargetSchema>;

// ---------------------------------------------------------------------------
// Business outcome — an expected alternate result at a specific step
// ---------------------------------------------------------------------------
export const BusinessOutcomeSchema = z.object({
  condition: z.enum(["text_present", "url_contains", "element_visible"]),
  value: z.string(),
  code: z.string(),
});
export type BusinessOutcome = z.infer<typeof BusinessOutcomeSchema>;

// ---------------------------------------------------------------------------
// Checkpoint — asserted after a step or at the end of the flow
// ---------------------------------------------------------------------------
export const CheckpointSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("url_contains"), value: z.string() }),
  z.object({ type: z.literal("text_present"), value: z.string() }),
  z.object({ type: z.literal("visible"), target: TargetSchema }),
  z.object({
    type: z.literal("any_of"),
    conditions: z.array(
      z.object({ type: z.enum(["url_contains", "text_present"]), value: z.string() })
    ),
  }),
]);
export type Checkpoint = z.infer<typeof CheckpointSchema>;

// ---------------------------------------------------------------------------
// Step — a single action in the capability flow
// ---------------------------------------------------------------------------
export const StepActionSchema = z.enum([
  "navigate",
  "click",
  "fill",
  "extract",
  "wait",
  "screenshot",
]);
export type StepAction = z.infer<typeof StepActionSchema>;

export const StepSchema = z.object({
  id: z.string(),
  action: StepActionSchema,
  risk_level: z.enum(["safe", "risky"]).default("safe"),
  target: TargetSchema.optional(),
  value: z.string().optional(),
  url: z.string().optional(),
  checkpoint: CheckpointSchema.optional(),
  business_outcomes: z.array(BusinessOutcomeSchema).default([]),
  timeout_ms: z.number().default(10000),
});
export type Step = z.infer<typeof StepSchema>;

// ---------------------------------------------------------------------------
// Input / Output parameter schemas
// ---------------------------------------------------------------------------
export const InputParamSchema = z.object({
  type: z.enum(["string", "number", "boolean"]),
  required: z.boolean().default(true),
  description: z.string().optional(),
});

export const OutputParamSchema = z.object({
  type: z.enum(["string", "number", "boolean", "currency"]),
  pii: z.boolean().default(false),
  redact_in_logs: z.boolean().default(false),
  description: z.string().optional(),
  selector: TargetSchema.optional(),
});
export type OutputParam = z.infer<typeof OutputParamSchema>;

// ---------------------------------------------------------------------------
// Tenant overrides — per-tenant specialisation without re-recording
// ---------------------------------------------------------------------------
export const TenantOverrideSchema = z.object({
  route_prefix: z.string().optional(),
  step_overrides: z.record(z.string(), z.object({ target: TargetSchema.optional() })).optional(),
  label_map: z.record(z.string(), z.string()).optional(),
});
export type TenantOverride = z.infer<typeof TenantOverrideSchema>;

// ---------------------------------------------------------------------------
// Capability Artifact — the top-level versioned, typed, serializable artifact
// ---------------------------------------------------------------------------
export const CapabilitySchema = z.object({
  id: z.string(),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  status: z.enum(["draft", "approved"]).default("draft"),
  description: z.string(),
  surface: z
    .object({
      type: z.enum(["web", "desktop"]),
      base_url: z.string().optional(),
    })
    .default({ type: "web" }),
  tenant_overrides: z.record(z.string(), TenantOverrideSchema).default({}),
  inputs: z.record(z.string(), InputParamSchema),
  steps: z.array(StepSchema),
  checkpoints: z.array(CheckpointSchema).default([]),
  outputs: z.record(z.string(), OutputParamSchema),
  recorded_at: z.string().optional(),
  discovery_run_id: z.string().optional(),
});
export type Capability = z.infer<typeof CapabilitySchema>;
