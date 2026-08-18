import fs from "fs";
import path from "path";

export interface LogEntry {
  ts: string;
  type: "run_start" | "step" | "business_outcome" | "success" | "failure" | "recovery" | "info";
  data: Record<string, unknown>;
}

export class EvidenceRecorder {
  private log: LogEntry[] = [];
  private runId: string;
  private dir: string;
  private verbose: boolean;

  constructor(baseDir: string, verbose = false) {
    this.verbose = verbose;
    this.runId = `run-${Date.now()}`;
    this.dir = path.join(baseDir, this.runId);
    fs.mkdirSync(this.dir, { recursive: true });
  }

  get runDirectory(): string {
    return this.dir;
  }

  startRun(capabilityId: string, inputs: Record<string, string>): void {
    this.append("run_start", { capabilityId, inputs });
  }

  logStep(stepId: string, action: string, status: string, error?: string): void {
    this.append("step", { stepId, action, status, error: error ?? null });
  }

  logBusinessOutcome(stepId: string, code: string): void {
    this.append("business_outcome", { stepId, code });
  }

  logSuccess(outputs: Record<string, unknown>): void {
    this.append("success", { outputs });
    this.flush();
  }

  logFailure(code: string, stepId: string, observed?: string): void {
    this.append("failure", { code, stepId, observed: observed ?? null });
    this.flush();
  }

  logInfo(message: string, data?: Record<string, unknown>): void {
    this.append("info", { message, ...data });
  }

  logAxTree(stepId: string, axTree: string): void {
    const file = path.join(this.dir, `ax-tree-${stepId}-${Date.now()}.json`);
    fs.writeFileSync(file, axTree, "utf8");
    this.append("info", { stepId, axTreeFile: file });
  }

  private append(type: LogEntry["type"], data: Record<string, unknown>): void {
    const entry: LogEntry = { ts: new Date().toISOString(), type, data };
    this.log.push(entry);
    // Write incrementally so partial runs are recoverable
    const file = path.join(this.dir, "run.jsonl");
    fs.appendFileSync(file, JSON.stringify(entry) + "\n", "utf8");
    if (this.verbose) console.log(`[${type.toUpperCase()}] ${JSON.stringify(data)}`);
  }

  private flush(): void {
    const summaryFile = path.join(this.dir, "summary.json");
    fs.writeFileSync(summaryFile, JSON.stringify(this.log, null, 2), "utf8");
  }

  getLog(): LogEntry[] {
    return this.log;
  }
}
