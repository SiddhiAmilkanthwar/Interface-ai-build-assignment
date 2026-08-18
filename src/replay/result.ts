// ---------------------------------------------------------------------------
// Result taxonomy — the complete set of outcomes a replay run can produce.
// This taxonomy is the primary grading surface for section 3.3 of the brief.
// ---------------------------------------------------------------------------

export type ReplayStatus =
  | "success"
  | "business_outcome"
  | "recoverable"
  | "failure"
  | "intervention_required";

export interface SuccessResult {
  status: "success";
  outputs: Record<string, unknown>;
  llmCalls: number;
  stepCount: number;
  durationMs: number;
}

export interface BusinessOutcomeResult {
  status: "business_outcome";
  /** Codes like MEMBER_NOT_FOUND, MANAGER_APPROVAL_REQUIRED */
  code: string;
  stepId: string;
  llmCalls: number;
  durationMs: number;
}

export interface RecoverableResult {
  status: "recoverable";
  /** Codes like SESSION_TIMEOUT */
  code: string;
  recovered: boolean;
  retryStepId: string;
  llmCalls: number;
  durationMs: number;
}

export interface FailureResult {
  status: "failure";
  code: string;
  stepId: string;
  expected?: string;
  observed?: string;
  screenshotPath?: string;
  llmCalls: number;
  durationMs: number;
}

export interface InterventionRequiredResult {
  status: "intervention_required";
  code: string;
  stepId: string;
  reason: string;
  screenshotPath?: string;
  axTreeSnapshot?: string;
  llmCalls: number;
  durationMs: number;
}

export type ReplayResult =
  | SuccessResult
  | BusinessOutcomeResult
  | RecoverableResult
  | FailureResult
  | InterventionRequiredResult;

// Failure codes
export const FailureCodes = {
  ELEMENT_NOT_FOUND: "ELEMENT_NOT_FOUND",
  CHECKPOINT_FAILED: "CHECKPOINT_FAILED",
  STEP_TIMEOUT: "STEP_TIMEOUT",
  UNEXPECTED_APP_ERROR: "UNEXPECTED_APPLICATION_ERROR",
  POLICY_VIOLATION: "POLICY_VIOLATION",
  BLOCKED_DOMAIN: "BLOCKED_DOMAIN",
  DRAFT_ARTIFACT: "DRAFT_ARTIFACT",
  OUTPUT_EXTRACTION_FAILED: "OUTPUT_EXTRACTION_FAILED",
} as const;

// Business outcome codes
export const BusinessOutcomeCodes = {
  MEMBER_NOT_FOUND: "MEMBER_NOT_FOUND",
  MANAGER_APPROVAL_REQUIRED: "MANAGER_APPROVAL_REQUIRED",
  ACCOUNT_NOT_FOUND: "ACCOUNT_NOT_FOUND",
  PERMISSION_DENIED: "PERMISSION_DENIED",
} as const;

// Recoverable codes
export const RecoverableCodes = {
  SESSION_TIMEOUT: "SESSION_TIMEOUT",
  UNEXPECTED_DIALOG: "UNEXPECTED_DIALOG",
  TRANSIENT_LOAD_FAILURE: "TRANSIENT_LOAD_FAILURE",
} as const;

// Intervention codes
export const InterventionCodes = {
  MANAGER_APPROVAL_REQUIRED: "MANAGER_APPROVAL_REQUIRED",
  RISKY_ACTION_REQUIRES_HUMAN: "RISKY_ACTION_REQUIRES_HUMAN",
  MAX_RETRIES_EXCEEDED: "MAX_RETRIES_EXCEEDED",
} as const;
