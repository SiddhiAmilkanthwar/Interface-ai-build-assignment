import { CapabilitySchema, type Capability } from "./schema.js";
import { ZodError } from "zod";

export interface ValidationResult {
  valid: boolean;
  capability?: Capability;
  errors?: string[];
}

export function validateCapability(raw: unknown): ValidationResult {
  const result = CapabilitySchema.safeParse(raw);
  if (result.success) {
    return { valid: true, capability: result.data };
  }
  const errors = (result.error as ZodError).errors.map(
    (e) => `${e.path.join(".")}: ${e.message}`
  );
  return { valid: false, errors };
}

export function assertApproved(cap: Capability): void {
  if (cap.status !== "approved") {
    throw new Error(
      `Capability '${cap.id}@${cap.version}' is still in 'draft' status. ` +
        `Run: npm run approve -- --capability ${cap.id}@${cap.version}`
    );
  }
}
