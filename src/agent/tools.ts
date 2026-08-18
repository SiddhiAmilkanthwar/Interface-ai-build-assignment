import type { PlaywrightAdapter } from "../surface/playwright-adapter.js";
import type { ToolDefinition } from "./llm-client.js";

// Tool definitions exposed to the LLM during discovery.
// `screenshot` is included but the agent's reasoning loop uses AX tree;
// screenshot() is called by the recorder on failure for human evidence.
export const AGENT_TOOLS: ToolDefinition[] = [
  {
    name: "read_ax_tree",
    description:
      "Read the current page's accessibility tree as structured JSON. Use this to observe the current UI state before deciding your next action.",
    parameters: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "navigate",
    description: "Navigate the browser to a URL.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "The full URL to navigate to." },
      },
      required: ["url"],
    },
  },
  {
    name: "click",
    description:
      "Click an element on the page. Specify how to find it using the most robust strategy available (role + name > label > text > xpath).",
    parameters: {
      type: "object",
      properties: {
        strategy: {
          type: "string",
          enum: ["role", "label", "aria_label", "text", "xpath", "css"],
          description: "Locator strategy to use.",
        },
        value: { type: "string", description: "Value for the strategy (e.g. element text, label text, xpath)." },
        role: { type: "string", description: "ARIA role (only when strategy='role')." },
        risk_level: {
          type: "string",
          enum: ["safe", "risky"],
          description: "Your assessment of this action's risk. 'risky' if it modifies data or is irreversible.",
        },
        observed_alternate_text: {
          type: "string",
          description: "Any error/not-found/approval text visible at this step. Leave empty if none.",
        },
      },
      required: ["strategy", "value", "risk_level"],
    },
  },
  {
    name: "fill",
    description: "Fill a text input field with a value.",
    parameters: {
      type: "object",
      properties: {
        strategy: {
          type: "string",
          enum: ["label", "aria_label", "xpath", "css"],
          description: "Locator strategy for the input field.",
        },
        value: { type: "string", description: "Locator value." },
        text: { type: "string", description: "Text to type into the field." },
        risk_level: { type: "string", enum: ["safe", "risky"] },
        observed_alternate_text: { type: "string" },
      },
      required: ["strategy", "value", "text", "risk_level"],
    },
  },
  {
    name: "extract",
    description: "Extract text content from an element.",
    parameters: {
      type: "object",
      properties: {
        strategy: { type: "string", enum: ["role", "label", "text", "xpath", "css"] },
        value: { type: "string" },
        label: { type: "string", description: "Human-readable name for what you're extracting (e.g. 'balance')." },
      },
      required: ["strategy", "value", "label"],
    },
  },
  {
    name: "wait",
    description: "Wait for a fixed number of milliseconds before proceeding.",
    parameters: {
      type: "object",
      properties: {
        ms: { type: "number", description: "Milliseconds to wait." },
      },
      required: ["ms"],
    },
  },
  {
    name: "screenshot",
    description: "Capture a screenshot of the current page state as evidence.",
    parameters: {
      type: "object",
      properties: {
        label: { type: "string", description: "Label for the screenshot file." },
      },
      required: ["label"],
    },
  },
  {
    name: "goal_complete",
    description:
      "Signal that the goal has been successfully achieved. Call this when you have reached the target state.",
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string", description: "Brief description of what was accomplished." },
        outputs: {
          type: "object",
          description: "Key-value pairs of any data extracted during the run.",
          additionalProperties: { type: "string" },
        },
      },
      required: ["summary"],
    },
  },
];

// Execute a tool call from the LLM against the live surface
export async function executeTool(
  toolName: string,
  args: Record<string, unknown>,
  adapter: PlaywrightAdapter,
  evidenceDir: string,
  stepCounter: { count: number }
): Promise<string> {
  stepCounter.count++;
  const n = stepCounter.count;

  switch (toolName) {
    case "read_ax_tree": {
      const axTree = await adapter.getAxTreeText();
      const MAX_AX = 4000;
      return axTree.length > MAX_AX ? axTree.slice(0, MAX_AX) + "\n...[truncated]" : axTree;
    }

    case "navigate": {
      await adapter.navigate(args.url as string);
      const state = await adapter.getState();
      return `Navigated to ${args.url}. Current URL: ${state.url}. Title: ${state.title}`;
    }

    case "click": {
      const target = buildTarget(args);
      await adapter.click(target);
      const state = await adapter.getState();
      return `Clicked element (strategy=${args.strategy}, value=${args.value}). Now at: ${state.url}`;
    }

    case "fill": {
      const target = buildTarget(args);
      await adapter.fill(target, args.text as string);
      return `Filled field (strategy=${args.strategy}, value=${args.value}) with provided text.`;
    }

    case "extract": {
      const target = buildTarget(args);
      const text = await adapter.extract(target);
      return `Extracted text from ${args.label}: "${text}"`;
    }

    case "wait": {
      await adapter.waitMs(args.ms as number);
      return `Waited ${args.ms}ms.`;
    }

    case "screenshot": {
      const screenshotPath = `${evidenceDir}/step-${n}-${args.label}.png`;
      await adapter.screenshot(screenshotPath);
      return `Screenshot saved to ${screenshotPath}`;
    }

    case "goal_complete": {
      return `GOAL_COMPLETE: ${args.summary}`;
    }

    default:
      return `Unknown tool: ${toolName}`;
  }
}

function buildTarget(args: Record<string, unknown>) {
  const strategy = args.strategy as string;
  const value = args.value as string;
  const role = args.role as string | undefined;

  const primary =
    strategy === "role"
      ? { strategy: "role" as const, role: role || "button", name: value }
      : strategy === "label"
      ? { strategy: "label" as const, value }
      : strategy === "aria_label"
      ? { strategy: "aria_label" as const, value }
      : strategy === "text"
      ? { strategy: "text" as const, value }
      : strategy === "xpath"
      ? { strategy: "xpath" as const, value }
      : { strategy: "css" as const, value };

  return { primary, fallbacks: [] as any[] };
}
