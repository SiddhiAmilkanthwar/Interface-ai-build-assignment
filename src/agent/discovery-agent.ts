import "dotenv/config";
import { LLMClient } from "./llm-client.js";
import { AGENT_TOOLS, executeTool } from "./tools.js";
import { PlaywrightAdapter } from "../surface/playwright-adapter.js";
import { PolicyEnforcer } from "../safety/policy.js";
import { EvidenceRecorder } from "../evidence/recorder.js";

export interface RecordedStep {
  toolName: string;
  args: Record<string, unknown>;
  result: string;
  risk_level: "safe" | "risky";
  observed_alternate_text?: string;
}

export interface DiscoveryResult {
  success: boolean;
  steps: RecordedStep[];
  outputs: Record<string, string>;
  summary: string;
  runId: string;
  evidenceDir: string;
  llmCallCount: number;
}

const SYSTEM_PROMPT = `You are a computer-use automation agent operating a legacy banking application.

Your job:
1. Observe the current page state using read_ax_tree
2. Decide the next action to take toward the goal
3. Execute the action using the available tools
4. Repeat until the goal is achieved, then call goal_complete

Rules:
- ALWAYS call read_ax_tree first to observe the page before acting
- Use the most robust locator strategy: role+name > aria_label > label > text > xpath
- When the AX tree shows a textbox with accessible name like: textbox "some-name", use strategy="aria_label" with value="some-name" to fill it
- When the AX tree shows a button like: button "some-name", use strategy="role" with role="button" and value="some-name"
- If you see a login page, log in with username "admin" and password "admin123"
- If you see a loading or "please wait" message, call wait(ms=2000) then read_ax_tree again
- If you see a confirmation dialog, confirm it to proceed
- If you see "Session expired", navigate back to /login and re-authenticate
- Tag each click/fill with risk_level: "risky" if it modifies data or is irreversible; "safe" otherwise
- Tag observed_alternate_text with any error/not-found/approval messages you see on screen
- Call goal_complete when you have definitively reached the target state
- Maximum 30 steps. If you cannot proceed, call goal_complete with summary="STUCK: <reason>"

The application URL is: ${process.env.BANK_URL || "http://localhost:3000"}`;

export class DiscoveryAgent {
  private llm: LLMClient;
  private adapter: PlaywrightAdapter;
  private policy: PolicyEnforcer;
  private recorder: EvidenceRecorder;
  private messages: Array<any> = [];
  private steps: RecordedStep[] = [];

  constructor() {
    this.llm = new LLMClient();
    this.adapter = new PlaywrightAdapter(process.env.HEADED === "true");
    this.policy = new PolicyEnforcer();
    this.recorder = new EvidenceRecorder("evidence/discovery", true);
  }

  async run(goal: string, url: string): Promise<DiscoveryResult> {
    await this.adapter.launch();
    this.recorder.startRun("discovery", { goal, url });

    console.log(`\n🔍 Discovery Agent starting`);
    console.log(`   Goal: ${goal}`);
    console.log(`   URL : ${url}\n`);

    // Navigate to start URL
    await this.adapter.navigate(url);

    this.messages = [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: `Goal: ${goal}\n\nStarting URL: ${url}\n\nBegin by reading the accessibility tree.` },
    ];

    const stepCounter = { count: 0 };
    const MAX_STEPS = 30;
    let finalOutputs: Record<string, string> = {};
    let finalSummary = "";
    let goalReached = false;

    while (stepCounter.count < MAX_STEPS) {
      const response = await this.llm.chat(this.messages as any, AGENT_TOOLS);
      this.recorder.logInfo("llm_response", {
        stopReason: response.stopReason,
        toolCalls: response.toolCalls.length,
        content: this.policy.redact(response.content || ""),
      });

      // Add assistant message to history
      if (response.toolCalls.length > 0) {
        this.messages.push({
          role: "assistant",
          content: null,
          tool_calls: response.toolCalls.map((tc) => ({
            id: tc.id,
            type: "function",
            function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
          })),
        });
      } else if (response.content) {
        // Detect goal_complete emitted as JSON content
        try {
          const parsed = JSON.parse(response.content.trim());
          if (parsed.summary) {
            goalReached = true;
            finalSummary = parsed.summary as string;
            finalOutputs = (parsed.outputs as Record<string, string>) || {};
            this.recorder.logSuccess(finalOutputs);
          }
        } catch { /* not JSON, ignore */ }
        this.messages.push({ role: "assistant", content: response.content });
        break;
      }

      if (response.toolCalls.length === 0) break;

      // Execute each tool call
      for (const tc of response.toolCalls) {
        console.log(`   🔧 ${tc.name}(${JSON.stringify(tc.arguments).slice(0, 80)})`);

        if (tc.name === "goal_complete" || (tc.name === "json" && tc.arguments.summary)) {
          goalReached = true;
          finalSummary = tc.arguments.summary as string;
          finalOutputs = (tc.arguments.outputs as Record<string, string>) || {};
          this.recorder.logSuccess(finalOutputs);
          break;
        }

        // Policy check
        if (tc.name === "navigate" && tc.arguments.url) {
          const domainCheck = this.policy.checkDomain(tc.arguments.url as string);
          if (!domainCheck.allowed) {
            const toolResult = `BLOCKED: ${domainCheck.reason}`;
            this.messages.push({ role: "tool", content: toolResult, tool_call_id: tc.id, name: tc.name });
            continue;
          }
        }

        // Capture AX tree before action for evidence
        if (tc.name !== "read_ax_tree" && tc.name !== "wait") {
          const axTree = await this.adapter.getAxTreeText();
          this.recorder.logAxTree(`pre-${tc.name}-${stepCounter.count}`, axTree);
        }

        const result = await executeTool(
          tc.name,
          tc.arguments,
          this.adapter,
          this.recorder.runDirectory,
          stepCounter
        );

        // Record the step
        if (tc.name !== "read_ax_tree" && tc.name !== "wait") {
          this.steps.push({
            toolName: tc.name,
            args: tc.arguments,
            result: this.policy.redact(result),
            risk_level: (tc.arguments.risk_level as "safe" | "risky") || "safe",
            observed_alternate_text: tc.arguments.observed_alternate_text as string | undefined,
          });
        }

        this.recorder.logStep(`step-${stepCounter.count}`, tc.name, "executed");

        // Add tool result to messages
        this.messages.push({
          role: "tool",
          content: result,
          tool_call_id: tc.id,
        });
      }

      if (goalReached) break;
    }

    await this.adapter.close();

    return {
      success: goalReached && !finalSummary.startsWith("STUCK"),
      steps: this.steps,
      outputs: finalOutputs,
      summary: finalSummary,
      runId: this.recorder.runDirectory,
      evidenceDir: this.recorder.runDirectory,
      llmCallCount: this.llm.callCount,
    };
  }
}
