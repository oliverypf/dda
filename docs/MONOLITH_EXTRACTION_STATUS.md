# Monolith Extraction Status — honest ledger

Version: v1.0 (post-Phase 5/6 host split & in-process facade)  
Updated: 2026-12-04 (baseline `7d39536` + working tree)  
Related: [ADR-0024](adr/0024-harness-facade-and-package-split.md), [ADR-0026](adr/0026-remove-read-only-execution-mode.md), [MULTI_PLATFORM_ARCHITECTURE](MULTI_PLATFORM_ARCHITECTURE.md), [LINUX_CLI_CONTRACT](LINUX_CLI_CONTRACT.md), [Lean Harness v2](design/lean-agent-architecture-design.md)

This document exists so nobody over-reads **or under-reads** the architecture split. It states plainly what has been moved out of `runtime/src/index.mjs`, what now lives in `runtime/src/host/` vs `packages/`, and what remains to be decoupled.

## TL;DR

`runtime/src/index.mjs` is **no longer a 6.7k–10k-line monolith**: it is now a **54-line thin CLI entry point** (`installStdoutEpipeGuard` → `logger.install` → `dispatchHostCommand` → JSON stdout).  
The runtime host layer has been split into **12 modules under `runtime/src/host/`** (plus 2 session modules under `runtime/src/kernel/`), `linux-cli/` has been implemented on top of `HarnessFacade`, and `HarnessFacade` now supports **in-process execution** (`mode: 'auto' | 'in-process' | 'subprocess'`) for non-task query/control commands.

However, the core orchestration modules (`host/task-orchestrator.mjs` ~3,577 lines, `host/read-model-projector.mjs` ~2,102 lines) still reside inside `runtime/src/host/` rather than `packages/harness-core`, and the repository still has no root `package.json` workspace.

## What exists now

| Area / Package | Status | Contents |
| --- | --- | --- |
| `packages/harness-model` | Standalone, tested | Canonical version constants (`versions.mjs`: Protocol `1.0`, Storage Schema `1`, App default `0.1.0`), CLI exit-code table + fail-closed mapper (`exit-codes.mjs`), `runtime_event` kind vocabulary + terminal helpers (`event-kinds.mjs`, including `control.*` kinds), and ADR-0027 async-safety vocabulary (`async-safety.mjs`: `EpochTuple`, `LEGACY_EPOCH_TUPLE`, error/event constants). Zero dependencies, zero platform code. |
| `packages/harness-core` | Standalone, tested | `HarnessFacade` (`harness-facade.mjs`) stable entry surface for shells (`VALID_MODES = auto \| in-process \| subprocess`; enforces `CONTROLLED` per ADR-0026), plus pure synchronous `ControlKernel` (`control-kernel.mjs`: zero-`await` run-to-completion epoch/descriptor checks, single-use `ActionCap`, `projectPairedTranscript`, hierarchical quota tree, and `ExtensionDomain` registry per ADR-0027). |
| `linux-cli/` | Implemented, tested | First real consumer of `HarnessFacade`: 13 modules under `linux-cli/src/` (`main.mjs`, `parse-args.mjs`, `runtime-bridge.mjs`, `approval.mjs`, `terminal-approval.mjs`, `outcome-ledger.mjs`, `event-classification.mjs`, `exit-codes.mjs`, `render.mjs`, `resolve-prompt.mjs`, `workspace.mjs`, `migrate.mjs`, `node-check.mjs`) and 9 test files under `linux-cli/test/`. |
| `runtime/src/index.mjs` | Thin CLI entry (54 lines) | Process startup logging, EPIPE guard, top-level `dispatchHostCommand(command)` call, stdout flush, exit handling. |
| `runtime/src/host/` | 12 extracted host modules | `cli-args-and-commands.mjs` (276 lines), `command-dispatcher.mjs` (201 lines), `deterministic-gate.mjs` (125 lines), `query-worker.mjs` (107 lines), `read-model-projector.mjs` (2,102 lines), `session-environment.mjs` (256 lines), `task-context-finalizer.mjs` (314 lines), `task-decision-recorder.mjs` (253 lines), `task-git-audit.mjs` (130 lines), `task-orchestrator.mjs` (3,577 lines), `task-runner-hooks.mjs` (394 lines), `task-workspace-wiring.mjs` (852 lines). |
| `runtime/src/kernel/` | 2 host session modules | `approval-session.mjs`, `clarification-session.mjs`. (Prime-style resident kernel / code cells / sandbox JS modules were physically removed in Lean Harness v2 Phase 6.) |

## What has been extracted / completed since v0.1

1. **Shared model vocabulary (`@dda/harness-model`)**: `HARNESS_PROTOCOL_VERSION` (`'1.0'`), `HARNESS_STORAGE_SCHEMA_VERSION` (`1`), `HARNESS_APP_VERSION` (`DDA_APP_VERSION` or `'0.1.0'`), `HARNESS_PRODUCER_VERSION`, `HARNESS_POLICY_VERSION`, plus exit-code and `runtime_event` kind vocabularies.
2. **CLI monolith decomposition (`runtime/src/index.mjs` → `runtime/src/host/*`)**:
   - Argv parsing and AsyncLocalStorage invocation context moved to `host/cli-args-and-commands.mjs`.
   - Command routing and `IN_PROCESS_SAFE_COMMANDS` moved to `host/command-dispatcher.mjs` (and resident desktop query worker in `host/query-worker.mjs`).
   - Deterministic three-state gate (`ALLOW` / `ASK_USER` / `HARD_DENY`) moved to `host/deterministic-gate.mjs`.
   - Task lifecycle split across `task-orchestrator.mjs`, `task-workspace-wiring.mjs`, `task-runner-hooks.mjs`, `task-context-finalizer.mjs`, `task-decision-recorder.mjs`, `task-git-audit.mjs`, and `session-environment.mjs`.
   - Read-model queries and diagnostics moved to `host/read-model-projector.mjs`.
3. **In-process `HarnessFacade` transport**: Non-task query/control commands (when running without custom `cwd`/`env`/`runtimeEntry`/`spawn`/`stdin`) execute in-process with `transport: 'in-process'`, preserving the exact frozen contract and fail-closed exit codes. Side-effecting `task` and `supervise` remain subprocess-isolated by default.
4. **Linux CLI client (`linux-cli/`)**: Built and tested against `HarnessFacade`.
5. **Unified `CONTROLLED` execution mode (ADR-0026)**: `READ_ONLY` execution mode removed from `HarnessFacade.task()` and `cli-args-and-commands.mjs` (legacy alias `CONTROLLED_WRITE` normalizes to `CONTROLLED`).

## Still NOT extracted — remaining seams and debts

- **Large host modules still live in `runtime/src/host/`**:
  - `host/task-orchestrator.mjs` (~3,577 lines / ~206 KB) and `host/read-model-projector.mjs` (~2,102 lines / ~111 KB) remain substantial modules inside `runtime/src/host/`, not yet decomposed into smaller domain services or moved into `packages/harness-core`.
  - `HarnessFacade` calls `runtime/src/host/command-dispatcher.mjs` via relative dynamic import; `packages/harness-core` does not yet own the orchestration implementation itself.
- **No repo-level npm workspace**: There is still no root `package.json`; cross-package and runtime→package imports use relative paths (`../../packages/harness-model/src/...`, `../../../runtime/src/...`).
- **Retained legacy governance/decision modules in `runtime/src/`**: Although Lean Harness v2 Phase 4 deleted 15+ overfitting/punitive/council modules (`trust-*`, `safety-state`, `safety-spectrum-gate`, `agent-council`, `execution-topology`, `candidate-fanout`, `credit-blame-ledger`, `repair-async-queue`, etc.), several modules flagged for retirement remain active and imported by `host/*`: `decision/engine.mjs`, `decision-trace.mjs`, `decision-evaluation.mjs`, `verdict-policy.mjs`, `rule-verifier.mjs`, `bayesian-assessment.mjs`, `evolution-control.mjs`, `evolution-evaluator.mjs`, `plugins/evolution-registry.mjs`, `repair-retest.mjs`.
- **Resident-kernel cleanup remnants**: While Phase 6 removed the JS resident-kernel/code-cells runtime modules under `runtime/src/kernel/`, native C/N-API sandbox sources and binary remain under `runtime/native/kernel-sandbox/`, and `kernel-effect-journal.json` path helpers remain in `runtime/src/platform/paths.mjs`.
- **No build step for Node runtime**: Runtime and `packages/*` remain plain Node 24 ESM `.mjs`.

## HarmonyOS status

`entry/src/main/ets` has evolved beyond the early single-page prototype: it now contains **25 files** (23 `.ets` files plus `acorn.js` / `acorn.d.ts`), including a local workbench layer (`WorkbenchStore.ets`, `LocalRoleOrchestrator.ets`, `LocalWorkspace.ets`, `LocalRunJournal.ets`, `ModelCatalog.ets`, `LocalCommandExecutor.ets`, `LocalSkills.ets`, `ChatCompletionStream.ets`, `ResponsesStream.ets`).

However, `pages/Index.ets` still holds both `WorkbenchStore` and the legacy `CodexSession` / `AppServerWebSocketTransport` transport, and HarmonyOS has **not** yet been migrated onto a shared `HarnessFacade`-backed adapter (see [HARMONYOS_PLATFORM.md §14](HARMONYOS_PLATFORM.md)).

## Next steps

1. Continue splitting `runtime/src/host/task-orchestrator.mjs` and `runtime/src/host/read-model-projector.mjs` into smaller, independently testable modules and decide which slices move into `packages/harness-core`.
2. Decide whether to retire or formally retain the still-imported governance/trace modules (`decision-trace.mjs`, `evolution-*`, `bayesian-assessment.mjs`, `decision/engine.mjs`) and clean up remaining `runtime/native/kernel-sandbox/` / `kernel-effect-journal.json` remnants.
3. Introduce a repo-level workspace (`package.json`) so `@dda/harness-model` and `@dda/harness-core` resolve by package name instead of relative paths.
4. Align HarmonyOS `WorkbenchStore` with the shared `HarnessFacade` / `HarnessReadModel` contract once the host boundary stabilizes.

## Verification note

The historical v0.1 starter baseline (`685 pass / 5 fail` on Node 24) predates Lean Harness v2 Phases 1–6 and the host split. Current verification is split across `packages/harness-model`, `packages/harness-core`, `linux-cli`, `runtime`, and `desktop` test suites.
