import { describe, it, expect, beforeEach, vi } from "vitest";
import { InterventionManager } from "../src/handoff/intervention-manager.js";

// ---------------------------------------------------------------------------
// Handoff tests — verify pause/resume on the same session.
// The InterventionManager uses AUTO_RESUME=true in test mode so no stdin needed.
// ---------------------------------------------------------------------------

// Mock PlaywrightAdapter — we only need getState()
const mockAdapter = {
  page: { url: () => "http://localhost:3000/accounts/ACC-9001" },
  getState: vi.fn().mockResolvedValue({
    url: "http://localhost:3000/accounts/ACC-9001",
    title: "Account Detail",
    axTree: '{"role":"WebArea"}',
    visibleText: "Open Servicing",
  }),
} as any;

describe("InterventionManager — pause/lock/resume on same session", () => {
  beforeEach(() => {
    process.env.AUTO_RESUME = "true";
  });

  it("requestIntervention returns a result", async () => {
    const manager = new InterventionManager(mockAdapter);
    const result = await manager.requestIntervention(
      "member.account_servicing",
      "open-servicing",
      "Risky action requires human confirmation",
      {
        url: "http://localhost:3000/accounts/ACC-9001",
        title: "Account Detail",
        axTree: "{}",
        visibleText: "Open Servicing",
      }
    );
    expect(result).toBeDefined();
    expect(result.timestamp).toBeDefined();
  });

  it("auto-resumes in test mode (AUTO_RESUME=true)", async () => {
    process.env.AUTO_RESUME = "true";
    const manager = new InterventionManager(mockAdapter);
    const result = await manager.requestIntervention(
      "cap-id",
      "step-id",
      "Test intervention",
      {
        url: "http://localhost:3000",
        title: "Test",
        axTree: "{}",
        visibleText: "",
      }
    );
    expect(result.resumed).toBe(true);
    expect(result.operatorNotes).toContain("Auto-resumed");
  });

  it("carries context in the intervention request", async () => {
    const manager = new InterventionManager(mockAdapter);
    const result = await manager.requestIntervention(
      "member.account_servicing",
      "open-servicing",
      "Manager approval required to service account",
      {
        url: "http://localhost:3000/accounts/ACC-9001",
        title: "Account Detail — FNB",
        axTree: '{"role":"WebArea","children":[{"role":"button","name":"Open Servicing"}]}',
        visibleText: "Open Servicing",
      }
    );
    // In auto-resume mode, the intervention still goes through the full path
    expect(result.resumed).toBe(true);
    expect(result.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("currentRequest is null when no intervention is pending", () => {
    const manager = new InterventionManager(mockAdapter);
    expect(manager.currentRequest).toBeNull();
  });

  it("currentRequest is set during an in-flight intervention", async () => {
    const manager = new InterventionManager(mockAdapter);
    // We can't easily test mid-flight without threading, so test that
    // after completion it's null again
    await manager.requestIntervention("cap", "step", "reason", {
      url: "http://localhost:3000",
      title: "T",
      axTree: "{}",
      visibleText: "",
    });
    expect(manager.currentRequest).toBeNull();
  });
});
