# BankOps CUA — Design Report

BankOps CUA is a vertical slice of a computer-use automation (CUA) system targeting hostile legacy banking UIs. It demonstrates the full loop: LLM-assisted discovery produces a typed capability artifact; a human approves it; a deterministic replay engine executes it with zero further LLM calls, under safety policy enforcement and human-in-the-loop escalation.

---

## Architecture

### Components

| Component | File(s) | Role |
|---|---|---|
| LegacyBank | `apps/legacy-bank/` | Hostile legacy target app (Express + EJS) |
| Discovery Agent | `src/agent/discovery-agent.ts` | LLM-driven browser automation that records steps |
| LLM Client | `src/agent/llm-client.ts` | Groq SDK wrapper with tool-call support |
| Agent Tools | `src/agent/tools.ts` | click, fill, navigate, extract, screenshot, goal_complete |
| Capability Schema | `src/capability/schema.ts` | Zod-validated artifact: steps, locators, outcomes, overrides |
| Capability Validator | `src/capability/validator.ts` | Parse + assert approved before replay |
| Capability Generator | `src/capability/generator.ts` | Maps discovery steps → typed artifact |
| Playwright Adapter | `src/surface/playwright-adapter.ts` | Multi-strategy locator resolution with fallback chain |
| Replay Engine | `src/replay/replay-engine.ts` | Deterministic step executor, zero LLM calls |
| Safety Policy | `src/safety/policy.ts` | Domain/action allowlist, PII redaction |
| Intervention Manager | `src/handoff/intervention-manager.ts` | CLI human-in-the-loop on the live browser session |
| Evidence Recorder | `src/evidence/recorder.ts` | Structured JSONL logs + screenshots |
| CLI | `src/cli/{discover,replay,approve}.ts` | Command-line entry points |

### Data Flow

```
Goal + URL
    │
    ▼
DiscoveryAgent ──(Groq LLM + tools)──► RecordedSteps
    │
    ▼
CapabilityGenerator ──(Zod)──► capability.json (status=draft)
    │
    ▼
approve CLI ──► capability.json (status=approved)
    │
    ▼
ReplayEngine ──(no LLM)──► ReplayResult
    │                       ├── success
    │                       ├── business_outcome
    │                       ├── recoverable
    │                       ├── failure
    │                       └── intervention_required
    │
    ▼
EvidenceRecorder ──► evidence/*.jsonl + screenshots
```

The capability JSON is the single seam between the LLM-assisted phase and the deterministic phase. The LLM is involved exactly once (discovery); every subsequent replay is reproducible, auditable, and offline-capable.

---

## Artifact schema

The capability artifact (`src/capability/schema.ts`, validated with Zod) carries everything the replay engine needs to execute a workflow without calling the LLM:

**Top-level fields** — `id`, `version`, `status` (`draft | approved`), `description`, `target_url`, `inputs` (named typed parameters with optional PII flags), `outputs` (named typed parameters with optional `redact_in_logs`), `tenant_overrides` (record keyed by tenant ID, each entry carrying `route_prefix`, `step_overrides`, and `label_map`), `checkpoints[]`, `steps[]`.

**Per-step fields** — `id`, `action` (navigate | fill | click | extract | wait | screenshot), `risk_level` (safe | risky | blocked), `target` (primary locator + `fallbacks[]`), `value` (may contain `{{input_param}}` interpolation), `timeout_ms`, `checkpoint` (per-step assertion), `business_outcomes[]` (text patterns that map to named codes).

**Locator strategies** — ordered by reliability: `role+name → label → aria_label → text → xpath → css → coords`. The `coords` strategy is a last-resort fallback for surfaces where no semantic anchor exists.

**Business outcomes** — each step can declare expected non-success states (`condition: text_present | url_contains`, `value`, `code`). When a condition fires, the engine returns `status: business_outcome` with the code, rather than a failure, so the caller can route it appropriately (e.g., `MEMBER_NOT_FOUND`, `MANAGER_APPROVAL_REQUIRED`).

The approval gate (`status: approved`) is enforced at the start of every replay run. A `draft` artifact is rejected before any browser interaction occurs.

---

## Determinism & error handling

**Zero LLM calls on replay.** The replay engine (`src/replay/replay-engine.ts`) has no import of `LLMClient`. A module-level `llmCalls` counter is exported and asserted to equal `0` in both the `determinism.test.ts` unit suite and in every integration test run. This is the hardest correctness invariant.

**Explicit error taxonomy.** The engine returns one of five typed results and never throws an unhandled exception:

| Status | Trigger | Operator action |
|---|---|---|
| `success` | All steps and checkpoints passed | Log and archive |
| `business_outcome` | A declared outcome condition matched | Route by code |
| `recoverable` | Session timeout detected; re-login attempted | Retry automatically |
| `failure` | Locator or checkpoint failed after all fallbacks | Page on-call |
| `intervention_required` | `risk_level: risky` step reached | Escalate to human |

**Session recovery.** The engine detects `SESSION_TIMEOUT` by checking for the login-page URL pattern after a step fails. It re-navigates to the login URL, replays the credential steps, and resumes from the failed step — one automatic retry before surfacing a `recoverable` result.

**Locator fallback chain.** Every target carries a `primary` strategy and a `fallbacks[]` array. The adapter (`src/surface/playwright-adapter.ts`) tries each in order, stops at the first that resolves to a single visible element, and records which strategy succeeded in the evidence log. Exhausting all strategies produces `ELEMENT_NOT_FOUND`.

**Determinism verified.** `determinism.test.ts` parses the same capability artifact five times, executes the step list five times with mocked adapter calls, and asserts that `llmCalls === 0` and that the step ID sequence is identical across all five runs.

---

## Heterogeneity & multi-tenant

**Surface abstraction seam.** The replay engine depends only on the `PlaywrightAdapter` interface — it calls `navigate`, `click`, `fill`, `extract`, `isTextPresent`, `urlContains`, and `screenshot`. To add a desktop surface (WinAppDriver, PyAutoGUI) or a terminal emulator (expect-style), an implementor writes a class that satisfies this interface and passes it to `ReplayEngine`. No changes to the engine, schema, or safety policy are required. The `coords` locator strategy exists precisely for surfaces where no accessibility tree is available; coordinates are expressed as `{ x, y }` fractions of viewport so they scale across resolutions.

**Capability portability across tenants.** Each capability artifact carries a `tenant_overrides` record keyed by tenant ID. Each entry specifies a `route_prefix`, a `label_map` (field-name remapping), and a `step_overrides` map of step-level patches — replacement locator strategies applied on top of the base capability before replay starts. For example, a credit union that calls the search field "Member Number" instead of "Member ID" would be expressed as:

```json
"cu-northwest": {
  "route_prefix": "/cu-northwest",
  "step_overrides": {
    "fill-member-id": { "target": { "primary": { "strategy": "label", "value": "Member Number:" } } }
  }
}
```

The replay engine resolves the active tenant's entry via `cap.tenant_overrides[tenantId]` and applies patches before the first step runs (`applyTenantOverrides` in `replay-engine.ts`), so a single approved capability serves multiple institution deployments without forking the artifact.

**Discovery generalises across surfaces.** The discovery agent records steps in terms of the same surface-agnostic action vocabulary (navigate, click, fill, extract). When a native-desktop adapter is wired in, the agent's tool loop is unchanged; only the adapter implementation differs. This means a capability discovered on a web surface can be migrated to a desktop surface by replacing the locator strategies in the artifact (e.g., swapping `xpath` for WinAppDriver `accessibility_id`) without touching the engine or safety layer.

---

## Escalation & handoff

The `InterventionManager` (`src/handoff/intervention-manager.ts`) is invoked when the replay engine encounters a step with `risk_level: risky`. It:

1. **Pauses the automation** and emits a structured CLI prompt with the capability ID, step ID, reason, and live browser URL.
2. **Hands the session to the operator** — the same Playwright browser instance remains open; the operator can interact with it directly. No separate co-browsing console or screen-share is required.
3. **Waits for `resume` or `abort`** on stdin. `resume` re-executes the paused step and continues the run; `abort` returns `status: intervention_required` with context.
4. **Records the intervention** in the JSONL evidence log with a timestamp, reason, and outcome.

The manager holds a `currentRequest` property that exposes the in-flight context to any external process (operator dashboard, Slack bot) that polls it. `AUTO_RESUME=true` bypasses stdin and immediately resumes — used in CI and integration tests.

The handoff is non-destructive: if the operator resolves the risky condition manually in the browser (e.g., obtains manager approval), resumption re-evaluates the step checkpoint and proceeds normally.

---

## Safety

**Pre-flight validation** runs before any browser interaction. `PolicyEnforcer.preflight(capability)` scans every step and rejects the capability if any step targets a domain outside the allowlist or uses a blocked action (`delete_account`, `transfer_money`, `wire_transfer`, `close_account`).

**Domain allowlist** — enforced on every `navigate` action at runtime, not just pre-flight. A step that tries to navigate to an unlisted domain returns `status: failure` with code `POLICY_VIOLATION` immediately, without executing the navigation.

**Action allowlist/blocklist** — the `ALLOWED_ACTIONS` set (`navigate`, `fill`, `click`, `extract`, `wait`, `screenshot`) is checked against each step's declared action. Any step with a blocked action is rejected at pre-flight.

**Risk classification** — steps are tagged `safe | risky | blocked` in the artifact. `blocked` steps are rejected at pre-flight. `risky` steps pause automation and invoke the intervention manager at runtime.

**PII redaction** in evidence logs:
- Regex patterns scrub passwords (via `type=password` field heuristic), SSNs (`\d{3}-\d{2}-\d{4}`), and 16-digit card numbers before writing to JSONL.
- Output parameters with `pii: true` and `redact_in_logs: true` are replaced with `[REDACTED]` in the `SUCCESS` event. The `member_id` field in the shipped capability demonstrates this: it appears as `[REDACTED]` in all evidence logs.
- Raw credentials are never serialised into capability artifacts or evidence files.

---

## Discovery Evidence

The discovery agent ran against a live LegacyBank session and produced `capabilities/discovered.json` (9 steps, `status: approved`). Evidence is in `evidence/discovery/`. The agent used `openai/gpt-oss-120b` via Groq with:
- Multi-strategy locator selection (`aria_label` preferred when AX tree shows a quoted accessible name)
- Malformed tool-call recovery: if the model emits a parseable JSON object as a tool call with an undeclared tool name, the client extracts and forwards it rather than retrying to exhaustion
- AX tree truncated to 4 000 chars to stay within context

The hand-authored `capabilities/member-account-servicing.v1.json` artifact (10 steps with richer fallbacks and checkpoint selectors) is also available and is the primary artifact for replay and integration tests.

---

## Test Results

All suites pass. The unit/integration split makes `llmCalls === 0` verifiable in isolation and under a live server.

| Suite | Pass | What it covers |
|---|---|---|
| `capability.test.ts` | 10/10 | Schema validation, approval gate, PII flags, tenant overrides |
| `safety.test.ts` | 17/17 | Domain/action allowlist, risk classification, PII redaction |
| `replay.test.ts` | 14/14 | Input interpolation, locator fallback order, result taxonomy |
| `determinism.test.ts` | 6/6 | **`llmCalls === 0`**, identical step sequences across 5 parses |
| `handoff.test.ts` | 5/5 | Intervention pause/resume, auto-resume in test mode |
| **Unit total** | **52/52** | `npm test` |
| `integration.test.ts` | 4/4 | Full live replay, MEMBER_NOT_FOUND, 5× determinism end-to-end |
| **Grand total** | **56/56** | `npm test && npm run test:integration` |

The `llmCalls === 0` counter is exported from `replay-engine.ts` and asserted in both `determinism.test.ts` (unit) and `integration.test.ts` (live run), covering the hardest correctness invariant — that no LLM call can creep into a replay path.

---

## Cuts

The following were explicitly out of scope for this vertical slice:

| Cut item | Reason |
|---|---|
| Real operator console / co-browsing UI | CLI mock demonstrates the seam; a full UI adds no design signal |
| Multi-tenant parallel execution runner | `tenant_overrides` schema seam is built; parallel worker pool is not |
| Desktop / native surface adapter | Interface seam exists in `PlaywrightAdapter`; WinAppDriver impl not built |
| Real banking data or credentials | Synthetic data only (`data/members.ts`); no real institution accessed |
| Session recording playback / diff mode | Core loop ships first |
| Scaling infrastructure (queues, workers) | Single-process; not needed for vertical slice validation |
| Model fine-tuning or prompt caching | Stock `openai/gpt-oss-120b` via Groq; tuning requires production data |
