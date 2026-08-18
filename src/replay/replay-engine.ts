import type { Capability, Step, Checkpoint, OutputParam, TenantOverride } from "../capability/schema.js";
import type { PlaywrightAdapter } from "../surface/playwright-adapter.js";
import { PolicyEnforcer, DEFAULT_POLICY } from "../safety/policy.js";
import { InterventionManager } from "../handoff/intervention-manager.js";
import { EvidenceRecorder } from "../evidence/recorder.js";
import {
  type ReplayResult,
  FailureCodes,
  BusinessOutcomeCodes,
  RecoverableCodes,
  InterventionCodes,
} from "./result.js";

// Replay engine never instantiates or calls the LLM — asserted by determinism.test.ts
export const LLM_CALLS = { count: 0 };

export interface ReplayOptions {
  inputs: Record<string, string>;
  evidenceDir?: string;
  tenantId?: string;
  allowAutoRecovery?: boolean;
  onStep?: (index: number, total: number, stepId: string, action: string) => void;
}

export class ReplayEngine {
  private policy: PolicyEnforcer;
  private intervention: InterventionManager;
  private recorder: EvidenceRecorder;
  private llmCallCount = 0;
  private startTime = 0;

  constructor(
    private adapter: PlaywrightAdapter,
    private options: ReplayOptions
  ) {
    this.policy = new PolicyEnforcer();
    this.intervention = new InterventionManager(adapter);
    this.recorder = new EvidenceRecorder(options.evidenceDir || "evidence/replay");
  }

  async run(cap: Capability): Promise<ReplayResult> {
    this.startTime = Date.now();
    this.llmCallCount = 0; // Always 0 — no LLM in replay

    this.recorder.startRun(cap.id, this.options.inputs);

    // Policy pre-flight — check all steps before executing any
    const violations = this.policy.validateCapabilityPolicy(cap);
    if (violations.length > 0) {
      return this.failure(FailureCodes.POLICY_VIOLATION, "pre-flight", undefined, violations.join("; "));
    }

    // Resolve tenant overrides
    const tenantOverrides = this.options.tenantId
      ? cap.tenant_overrides[this.options.tenantId]
      : undefined;

    const steps = cap.steps.map((step) => this.applyTenantOverrides(step, tenantOverrides, cap));
    const totalSteps = steps.length;

    for (let stepIndex = 0; stepIndex < steps.length; stepIndex++) {
      const step = steps[stepIndex];
      this.recorder.logStep(step.id, step.action, "starting");

      // Check for risky actions — route to intervention if required
      if (this.policy.requiresConfirmation(step)) {
        const interventionResult = await this.intervention.requestIntervention(
          cap.id,
          step.id,
          `Step '${step.id}' is marked risk_level='risky' and requires human confirmation.`,
          await this.adapter.getState()
        );

        if (!interventionResult.resumed) {
          const screenshotPath = await this.captureScreenshot(cap.id, step.id);
          return {
            status: "intervention_required",
            code: InterventionCodes.RISKY_ACTION_REQUIRES_HUMAN,
            stepId: step.id,
            reason: `Human operator did not resume after intervention for risky step '${step.id}'`,
            screenshotPath,
            llmCalls: this.llmCallCount,
            durationMs: Date.now() - this.startTime,
          };
        }
        this.recorder.logStep(step.id, step.action, "resumed-after-intervention");
      }

      // Execute the step
      const stepResult = await this.executeStep(step, cap);
      if (stepResult !== null) {
        return stepResult; // business outcome, failure, or intervention
      }

      this.recorder.logStep(step.id, step.action, "completed");
      this.options.onStep?.(stepIndex + 1, totalSteps, step.id, step.action);
    }

    // Final checkpoints
    for (const checkpoint of cap.checkpoints) {
      const checkResult = await this.evaluateCheckpoint(checkpoint);
      if (!checkResult.passed) {
        const screenshotPath = await this.captureScreenshot(cap.id, "final-checkpoint");
        return this.failure(
          FailureCodes.CHECKPOINT_FAILED,
          "final-checkpoint",
          screenshotPath,
          checkResult.reason
        );
      }
    }

    // Extract outputs
    const outputs = await this.extractOutputs(cap);
    const loggableOutputs = this.policy.redactOutputs(outputs, cap.outputs);

    this.recorder.logSuccess(loggableOutputs);

    return {
      status: "success",
      outputs,
      llmCalls: this.llmCallCount,
      stepCount: steps.length,
      durationMs: Date.now() - this.startTime,
    };
  }

  private async executeStep(step: Step, cap: Capability): Promise<ReplayResult | null> {
    const inputs = this.options.inputs;

    try {
      // Check for session timeout before any step
      const sessionExpired = await this.adapter.isTextPresent("Session expired");
      if (sessionExpired) {
        const recovered = await this.recoverSession();
        if (recovered) {
          this.recorder.logStep(step.id, "recovery", "session-timeout-recovered");
          return {
            status: "recoverable",
            code: RecoverableCodes.SESSION_TIMEOUT,
            recovered: true,
            retryStepId: step.id,
            llmCalls: this.llmCallCount,
            durationMs: Date.now() - this.startTime,
          };
        }
        return this.failure(FailureCodes.UNEXPECTED_APP_ERROR, step.id, undefined, "Session expired and recovery failed");
      }

      // Execute action
      switch (step.action) {
        case "navigate": {
          const url = this.interpolate(step.url || "", inputs);
          const domainCheck = this.policy.checkDomain(url);
          if (!domainCheck.allowed) {
            return this.failure(FailureCodes.BLOCKED_DOMAIN, step.id, undefined, domainCheck.reason);
          }
          await this.adapter.navigate(url);
          break;
        }
        case "click": {
          if (!step.target) throw new Error(`Step '${step.id}': click requires a target`);
          await this.adapter.click(step.target, step.timeout_ms);
          break;
        }
        case "fill": {
          if (!step.target) throw new Error(`Step '${step.id}': fill requires a target`);
          const value = this.interpolate(step.value || "", inputs);
          await this.adapter.fill(step.target, value, step.timeout_ms);
          break;
        }
        case "extract": {
          // Extract is handled in extractOutputs(); no-op here
          break;
        }
        case "wait": {
          await this.adapter.waitMs(step.timeout_ms || 1000);
          break;
        }
        case "screenshot": {
          const path = `evidence/replay/${cap.id}-${step.id}.png`;
          await this.adapter.screenshot(path);
          break;
        }
      }

      // Check business outcomes for this step
      for (const bo of step.business_outcomes || []) {
        let matched = false;
        if (bo.condition === "text_present") {
          matched = await this.adapter.isTextPresent(bo.value);
        } else if (bo.condition === "url_contains") {
          matched = this.adapter.urlContains(bo.value);
        }

        if (matched) {
          this.recorder.logBusinessOutcome(step.id, bo.code);
          // Special case: manager approval → route to intervention
          if (bo.code === BusinessOutcomeCodes.MANAGER_APPROVAL_REQUIRED) {
            const screenshotPath = await this.captureScreenshot(cap.id, step.id);
            const state = await this.adapter.getState();
            const interventionResult = await this.intervention.requestIntervention(
              cap.id, step.id,
              "Manager approval required to proceed.",
              state
            );
            if (interventionResult.resumed) {
              return null; // continue replay
            }
            return {
              status: "intervention_required",
              code: InterventionCodes.MANAGER_APPROVAL_REQUIRED,
              stepId: step.id,
              reason: "Manager approval required",
              screenshotPath,
              llmCalls: this.llmCallCount,
              durationMs: Date.now() - this.startTime,
            };
          }

          return {
            status: "business_outcome",
            code: bo.code,
            stepId: step.id,
            llmCalls: this.llmCallCount,
            durationMs: Date.now() - this.startTime,
          };
        }
      }

      // Per-step checkpoint
      if (step.checkpoint) {
        const checkResult = await this.evaluateCheckpoint(step.checkpoint);
        if (!checkResult.passed) {
          const screenshotPath = await this.captureScreenshot(cap.id, step.id);
          return this.failure(FailureCodes.CHECKPOINT_FAILED, step.id, screenshotPath, checkResult.reason);
        }
      }

      this.recorder.logStep(step.id, step.action, "completed");
      return null; // continue to next step

    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const screenshotPath = await this.captureScreenshot(cap.id, step.id);
      this.recorder.logStep(step.id, step.action, "failed", message);
      return this.failure(FailureCodes.ELEMENT_NOT_FOUND, step.id, screenshotPath, message);
    }
  }

  private async evaluateCheckpoint(checkpoint: Checkpoint): Promise<{ passed: boolean; reason?: string }> {
    switch (checkpoint.type) {
      case "url_contains":
        return this.adapter.urlContains(checkpoint.value)
          ? { passed: true }
          : { passed: false, reason: `URL '${this.adapter.page.url()}' does not contain '${checkpoint.value}'` };

      case "text_present":
        return (await this.adapter.isTextPresent(checkpoint.value))
          ? { passed: true }
          : { passed: false, reason: `Text '${checkpoint.value}' not visible on page` };

      case "visible": {
        try {
          await this.adapter.resolveLocator(checkpoint.target, 5000);
          return { passed: true };
        } catch {
          return { passed: false, reason: `Element for checkpoint not visible` };
        }
      }

      case "any_of": {
        for (const cond of checkpoint.conditions) {
          if (cond.type === "url_contains" && this.adapter.urlContains(cond.value)) return { passed: true };
          if (cond.type === "text_present" && (await this.adapter.isTextPresent(cond.value))) return { passed: true };
        }
        return { passed: false, reason: `None of the any_of conditions matched` };
      }
      default:
        return { passed: false, reason: "Unknown checkpoint type" };
    }
  }

  private async extractOutputs(cap: Capability): Promise<Record<string, unknown>> {
    const outputs: Record<string, unknown> = {};

    for (const [key, def] of Object.entries(cap.outputs) as [string, OutputParam][]) {
      if (def.selector) {
        try {
          outputs[key] = await this.adapter.extract(def.selector);
        } catch {
          outputs[key] = null;
        }
      }
    }

    // Also extract from iframe content if present
    const page = this.adapter.page;
    try {
      const iframes = page.frames();
      for (const frame of iframes) {
        if (frame === page.mainFrame()) continue;
        const accountType = await frame.locator("#svc-account-type").textContent().catch(() => null);
        const status = await frame.locator("#svc-status").textContent().catch(() => null);
        const memberId = await frame.locator("#svc-member-id").textContent().catch(() => null);
        if (accountType) outputs.account_type = accountType.trim();
        if (status) outputs.status = status.trim();
        if (memberId) outputs.member_id = memberId.trim();
      }
    } catch {
      // Iframe extraction is best-effort
    }

    return outputs;
  }

  private async recoverSession(): Promise<boolean> {
    try {
      const loginUrl = `${process.env.BANK_URL || "http://localhost:3000"}/login`;
      await this.adapter.navigate(loginUrl);
      await this.adapter.fill(
        { primary: { strategy: "label", value: "User ID" }, fallbacks: [{ strategy: "aria_label", value: "username" }] },
        process.env.BANK_USERNAME || "admin"
      );
      await this.adapter.fill(
        { primary: { strategy: "label", value: "Password" }, fallbacks: [{ strategy: "aria_label", value: "password" }] },
        process.env.BANK_PASSWORD || "admin123"
      );
      await this.adapter.click({
        primary: { strategy: "role", role: "button", name: "LOGIN" },
        fallbacks: [{ strategy: "text", value: "LOGIN" }],
      });
      return true;
    } catch {
      return false;
    }
  }

  private interpolate(template: string, inputs: Record<string, string>): string {
    return template.replace(/\{\{(\w+)\}\}/g, (_, key) => inputs[key] ?? `{{${key}}}`);
  }

  private applyTenantOverrides(step: Step, overrides: TenantOverride | undefined, _cap: Capability): Step {
    if (!overrides) return step;
    const stepOverride = overrides?.step_overrides?.[step.id];
    if (!stepOverride) return step;
    return {
      ...step,
      target: stepOverride.target ?? step.target,
    };
  }

  private async captureScreenshot(capId: string, stepId: string): Promise<string> {
    try {
      const path = `evidence/replay/${capId}-${stepId}-${Date.now()}.png`;
      await this.adapter.screenshot(path);
      return path;
    } catch {
      return "";
    }
  }

  private failure(
    code: string,
    stepId: string,
    screenshotPath?: string,
    observed?: string
  ): ReplayResult {
    this.recorder.logFailure(code, stepId, observed);
    return {
      status: "failure",
      code,
      stepId,
      observed,
      screenshotPath,
      llmCalls: this.llmCallCount,
      durationMs: Date.now() - this.startTime,
    };
  }
}
