import Groq from "groq-sdk";

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface LLMResponse {
  content: string | null;
  toolCalls: ToolCall[];
  stopReason: string;
}

export class LLMClient {
  private client: Groq;
  private model: string;
  callCount = 0;

  constructor() {
    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) throw new Error("GROQ_API_KEY environment variable is not set");
    this.client = new Groq({ apiKey });
    this.model = "openai/gpt-oss-120b";
  }

  async chat(
    messages: Array<{ role: "system" | "user" | "assistant" | "tool"; content: string; tool_call_id?: string; name?: string }>,
    tools: ToolDefinition[],
    maxRetries = 3
  ): Promise<LLMResponse> {
    this.callCount++;

    const groqTools = tools.map((t) => ({
      type: "function" as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));

    let lastError: unknown;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const response = await this.client.chat.completions.create({
          model: this.model,
          messages: messages as any,
          tools: groqTools,
          tool_choice: "auto",
          max_tokens: 4096,
          temperature: 0.1,
        });

        const choice = response.choices[0];
        const message = choice.message;

        const toolCalls: ToolCall[] = (message.tool_calls || []).map((tc) => ({
          id: tc.id,
          name: tc.function.name,
          arguments: JSON.parse(tc.function.arguments || "{}"),
        }));

        return {
          content: message.content || null,
          toolCalls,
          stopReason: choice.finish_reason || "stop",
        };
      } catch (err: any) {
        lastError = err;
        const isTUF =
          err?.status === 400 &&
          (err?.error?.code === "tool_use_failed" ||
           err?.error?.code === "output_parse_failed" ||
           String(err?.message).includes("tool_use_failed") ||
           String(err?.message).includes("output_parse_failed"));

        if (isTUF) {
          const raw: string = err?.error?.failed_generation ?? "";

          // Recovery 1: well-formed JSON tool call emitted with wrong/undeclared name
          try {
            const parsed = JSON.parse(raw);
            if (parsed.name && parsed.arguments !== undefined) {
              console.warn(`   ⚠️  Recovering malformed tool call: ${parsed.name}`);
              return {
                content: null,
                toolCalls: [{ id: `recovered-${Date.now()}`, name: parsed.name, arguments: parsed.arguments }],
                stopReason: "tool_calls",
              };
            }
          } catch {
            // not JSON — fall through
          }

          // Recovery 2: plain-text goal completion (model "thinks" instead of calling tool)
          const lower = raw.toLowerCase();
          if (lower.includes("goal") && (lower.includes("achiev") || lower.includes("complet") || lower.includes("reached"))) {
            console.warn(`   ⚠️  Recovering plain-text goal completion`);
            return {
              content: null,
              toolCalls: [{ id: `recovered-${Date.now()}`, name: "goal_complete", arguments: { summary: raw, outputs: {} } }],
              stopReason: "tool_calls",
            };
          }
        }

        if (isTUF && attempt < maxRetries) {
          console.warn(`   ⚠️  LLM parse failed (attempt ${attempt}/${maxRetries}), retrying...`);
          await new Promise((r) => setTimeout(r, 1000 * attempt));
          continue;
        }
        throw err;
      }
    }
    throw lastError;
  }
}
