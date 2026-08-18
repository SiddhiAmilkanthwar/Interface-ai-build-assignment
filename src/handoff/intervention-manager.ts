import readline from "readline";
import type { PlaywrightAdapter, SessionState } from "../surface/playwright-adapter.js";

// ---------------------------------------------------------------------------
// InterventionManager — pause/lock/resume on the SAME Playwright session.
//
// The handoff mechanism:
//   1. Automation detects it cannot safely proceed → calls requestIntervention()
//   2. The live browser session stays open (same Page, same cookies, same context)
//   3. A CLI prompt is printed so the human operator can interact manually
//      in that browser window
//   4. Human types "resume" or "abort" at the CLI
//   5. Control returns to the replay engine
//
// The operator UI is a mock CLI prompt — the control-transfer model and
// same-session handoff are real; the console is the documented Cut.
// ---------------------------------------------------------------------------

export interface InterventionRequest {
  capabilityId: string;
  stepId: string;
  reason: string;
  state: SessionState;
  timestamp: string;
}

export interface InterventionResult {
  resumed: boolean;
  operatorNotes?: string;
  timestamp: string;
}

export class InterventionManager {
  private pendingRequest: InterventionRequest | null = null;

  constructor(private adapter: PlaywrightAdapter) {}

  async requestIntervention(
    capabilityId: string,
    stepId: string,
    reason: string,
    state: SessionState
  ): Promise<InterventionResult> {
    const request: InterventionRequest = {
      capabilityId,
      stepId,
      reason,
      state,
      timestamp: new Date().toISOString(),
    };

    this.pendingRequest = request;

    console.log("\n" + "=".repeat(70));
    console.log("🔴 INTERVENTION REQUIRED — AUTOMATION PAUSED");
    console.log("=".repeat(70));
    console.log(`  Capability : ${capabilityId}`);
    console.log(`  Step       : ${stepId}`);
    console.log(`  Reason     : ${reason}`);
    console.log(`  URL        : ${state.url}`);
    console.log(`  Time       : ${request.timestamp}`);
    console.log("-".repeat(70));
    console.log("The browser session is LIVE and waiting for your action.");
    console.log("Switch to the browser, complete the required step manually,");
    console.log("then return here and type 'resume' to continue automation.");
    console.log("Type 'abort' to stop the run.");
    console.log("=".repeat(70) + "\n");

    const result = await this.awaitOperatorDecision();
    this.pendingRequest = null;

    if (result.resumed) {
      console.log("\n✅ Operator resumed automation. Continuing replay...\n");
    } else {
      console.log("\n⛔ Operator aborted. Run terminated.\n");
    }

    return result;
  }

  private awaitOperatorDecision(): Promise<InterventionResult> {
    return new Promise((resolve) => {
      // In test environments, auto-resolve to resume
      if (process.env.NODE_ENV === "test" || process.env.AUTO_RESUME === "true") {
        resolve({
          resumed: true,
          operatorNotes: "Auto-resumed (test mode)",
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
      });

      const prompt = () => {
        rl.question("Operator > ", (answer) => {
          const cmd = answer.trim().toLowerCase();
          if (cmd === "resume") {
            rl.close();
            resolve({
              resumed: true,
              operatorNotes: `Operator resumed at ${new Date().toISOString()}`,
              timestamp: new Date().toISOString(),
            });
          } else if (cmd === "abort") {
            rl.close();
            resolve({
              resumed: false,
              operatorNotes: `Operator aborted at ${new Date().toISOString()}`,
              timestamp: new Date().toISOString(),
            });
          } else {
            console.log(`  Unknown command '${cmd}'. Type 'resume' or 'abort'.`);
            prompt();
          }
        });
      };

      prompt();
    });
  }

  get currentRequest(): InterventionRequest | null {
    return this.pendingRequest;
  }
}
