# BankOps CUA

Computer-Use Automation engine for legacy banking UIs.

## Overview

BankOps CUA automates a hostile legacy banking UI (LegacyBank) using an LLM-driven discovery agent that records capability artifacts, followed by a fully deterministic replay engine that executes them without LLM involvement. Every risky step is gated by a safety policy and human-in-the-loop handoff.

## Architecture

```
apps/legacy-bank/          Express + EJS server — hostile legacy UI target
src/agent/                 Groq LLM client + discovery agent + agent tools
src/capability/            Zod schema + validator + capability generator
src/replay/                Deterministic replay engine + result taxonomy
src/surface/               Playwright adapter (multi-strategy locators)
src/safety/                Policy enforcer (domain/action allowlist, PII redaction)
src/handoff/               CLI human-in-the-loop intervention manager
src/evidence/              Structured JSONL evidence recorder + screenshots
src/cli/                   discover / replay / approve CLI commands
capabilities/              Versioned capability artifact JSON files
evidence/                  Discovery and replay run evidence (logs + screenshots)
tests/                     Unit, logic, and integration tests (Vitest)
```

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Install Playwright browsers
npx playwright install chromium

# 3. Copy and configure environment
cp .env.example .env
# Edit .env: set GROQ_API_KEY, BANK_URL, credentials

# 4. Start LegacyBank server (terminal 1)
npm run dev

# 5. Run unit tests
npm test

# 6. Run integration tests (requires server)
npm run test:integration
```

## CLI Commands

### Discover
Runs the LLM discovery agent against a live LegacyBank session and produces a capability artifact.

```powershell
node --loader ts-node/esm src/cli/discover.ts `
  --goal "Find member 67890, open their savings account, and reach the servicing screen" `
  --url "http://localhost:3000" `
  --output capabilities/discovered.json `
  --id member.account_servicing
```

The pre-recorded discovery run output is `capabilities/discovered.json` (9 steps, `status: approved`).
Evidence from the live run is in `evidence/discovery/`.

### Approve
Gates the artifact for replay. Replay refuses to run `draft` capabilities.

```powershell
# Approve by ID (looks for capabilities/member-account-servicing.v1.json)
node --loader ts-node/esm src/cli/approve.ts --capability member.account_servicing@1.0.0

# Or point at a file directly
node --loader ts-node/esm src/cli/approve.ts `
  --capability member.account_servicing `
  --capability-file capabilities/discovered.json
```

### Replay
Deterministically replays an approved capability without LLM.

```powershell
# Success path — member 67890 exists
$env:AUTO_RESUME="true"
node --loader ts-node/esm src/cli/replay.ts `
  --capability member.account_servicing `
  --capability-file capabilities/member-account-servicing.v1.json `
  --member-id 67890

# Business outcome — MEMBER_NOT_FOUND
$env:AUTO_RESUME="true"
node --loader ts-node/esm src/cli/replay.ts `
  --capability member.account_servicing `
  --capability-file capabilities/member-account-servicing.v1.json `
  --member-id 99999
```

> **Note:** `$env:AUTO_RESUME="true"` bypasses the interactive CLI prompt for the `risky` step. Omit it to experience the real human-handoff pause.

## Design Decisions

See [REPORT.md](./REPORT.md) for full design rationale, cuts, and trade-offs.

## Credential Security

- The `.env` file is git-ignored. Never commit secrets.
- All PII (member IDs, SSNs, card numbers, passwords) is redacted in JSONL logs.
- Replay artifacts do not store raw PII — outputs are templated with `pii: true` flags.
- The Groq API key is scoped to this project only. Rotate after use.

## Test Coverage

| Suite | Tests | What it covers |
|---|---|---|
| `capability.test.ts` | 10 | Schema validation, approval gate, PII flags, tenant overrides |
| `safety.test.ts` | 17 | Domain/action allowlist, risk classification, PII redaction |
| `replay.test.ts` | 14 | Input interpolation, locator fallback order, result taxonomy |
| `determinism.test.ts` | 6 | Zero LLM calls, identical step sequences across 5 parses |
| `handoff.test.ts` | 5 | Intervention pause/resume, auto-resume in test mode |
| `integration.test.ts` | 4 | Full live replay, MEMBER_NOT_FOUND, 5× determinism |

**Total: 56 tests**

## Evidence

Discovery and replay runs write structured evidence to `evidence/`:

```
evidence/
  discovery/
    <run-id>/
      run.jsonl              # Per-step LLM events (tool calls, results, errors)
      ax-tree-pre-<action>-<ts>.json  # AX tree snapshot before each action
  replay/
    <run-id>/
      run.jsonl              # Per-step replay events
      summary.json           # Final result, outputs, LLM call count
    <cap-id>-<step>-<ts>.png # Checkpoint screenshots
  replay-success/            # Integration test evidence — success path
  replay-business-outcome/   # Integration test evidence — MEMBER_NOT_FOUND path
```

JSONL and JSON evidence files are committed. Screenshot `.png` files are git-ignored (binary, large).

## Notes

- The LegacyBank server is synthetic only — no real banking data or credentials.
- The `HIGH_VALUE_THRESHOLD` environment variable controls when MANAGER_APPROVAL_REQUIRED fires (default: frozen accounts only).
- `AUTO_RESUME=true` in `tests/setup.ts` bypasses interactive CLI prompts during tests.
