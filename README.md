# RookieDSH

RookieDSH is a **Local-first Agent Control Plane and Desktop Operations Center** for DeepSeek Harness.

Current release: `v0.7.2` — Pre-Execution Reliability Batch B.

RookieDSH starts the DeepSeek Harness runtime, waits for its local web UI, and embeds that UI inside the Electron window. It also provides a lightweight Control Center for runtime visibility, model endpoint registration, workspace metadata and update checks. It does not open an external browser.

## Architecture

```text
Electron Main
  ├── Runtime lifecycle and process cleanup
  ├── Runtime output channel and operation coordinator
  ├── Platform Core resource, workspace and binding services
  ├── Task, Run and EventBus operational services
  ├── Runtime Adapter and DSH native Provider Bridge
  ├── DeepSeek Harness runtime registry
  ├── Model endpoint registry and health checks
  ├── Workspace metadata and bindings
  ├── JSON configuration and persistence
  ├── Update providers and version checks
  └── Harness BrowserView

Preload IPC
  └── Exposes typed runtime, resource, update and shell APIs

Renderer
  ├── Startup state screen
  └── Overlay Control Center

Future execution boundary
  └── Typed RuntimeExecutionPort (not enabled for DSH in v0.7.2)

DeepSeek Harness
  └── Embedded at the configured local URL
```

Renderer code does not access the filesystem, network or runtime process directly. Resource and update operations go through Preload IPC to the Electron Main Process.

Platform operations use a unified `platform` IPC namespace. `workspaces[]`, `tasks[]`, `runs[]`, `runtimeInstances[]`, `modelEndpoints[]` and `runtimeModelBindings[]` are the canonical records. `resources[]`, `capabilities[]` and derived graph edges are compatibility projections only; reads rebuild projections from canonical state and never write them back. Task/Run mutations and their audit event are committed together before the live EventBus notifies the Control Center.

## Startup Flow

1. Electron creates the RookieDSH window and startup screen.
2. The JSON configuration is loaded from Electron `userData`; missing or invalid configuration is replaced with defaults.
3. When `runtime.autoStart` is enabled, RookieDSH starts the configured DeepSeek Harness command.
4. Runtime stdout and stderr are captured in a bounded in-memory log buffer and delivered through a separate batched output channel.
5. RookieDSH reports process, port, HTTP and page readiness separately while waiting for the configured Harness URL.
6. The Harness UI is loaded into the embedded BrowserView.
7. Runtime state is synchronized into the local runtime registry.

The default runtime URL is `http://localhost:3080`. Windows command resolution supports `dsh.cmd`, `dsh.ps1` and the configured fallback command. The normal startup timeout is `runtime.startTimeout` (45 seconds by default); `runtime.startupTimeout` remains accepted as a legacy config alias. Controlled update restarts use `runtime.updateRestartTimeout` (120 seconds by default). The runtime provider does not launch an external browser.

## Runtime Management

The Runtime state machine uses:

```text
STOPPED → STARTING → RUNNING → STOPPING → STOPPED
                         └──────→ FAILED
```

Runtime status, process ID, URL, start time, errors and recent logs are owned by Main Process. The runtime registry stores the DeepSeek Harness identity, detected version, capabilities and native process metadata. Version detection uses the configured CLI and does not perform upgrades.

Runtime output is not a lifecycle transition: output does not rewrite the Runtime registry, refresh Provider/model data or persist token streams. START, STOP, RESTART, UPDATE, future execution dispatch and application quit share one Main-process operation coordinator.

When RookieDSH closes, it removes embedded views and stops the Harness process tree. Runtime state changes are also projected into the Core event stream.

## Resource Integration

The Models view supports OpenAI-compatible endpoints. It currently supports:

- Add and remove endpoint metadata
- Test connectivity through `GET /v1/models`
- Discover model IDs
- Persist endpoint status, discovered models and the latest error

Endpoint availability and model resource state are kept separate. A successful `/v1/models` response proves that the endpoint is reachable and a model is discovered; it does not claim that the model is loaded. Without an official loaded-model query, models remain `DISCOVERED` and the UI reports that loaded state is unavailable. Offline checks preserve the last known model catalog.

The default form is prepared for the LM Studio endpoint `http://10.18.143.100:1234/v1`, but it is not added automatically. Workspace metadata can bind a registered workspace to a runtime ID and model endpoint ID without deleting or modifying the real workspace directory.

The Models view keeps RookieDSH Model Endpoints separate from DeepSeek Harness native Providers. Provider reads, model catalogs, redacted credential status and model discovery use the DSH local RPC API exposed by the running Harness. Import, Bind and Unbind are explicit actions; startup never overwrites existing DSH settings. A matching native Provider is reused instead of creating a duplicate. Applying a new OpenAI-compatible endpoint uses DSH's `llm-pi-ai` settings namespace and `openai-completions` protocol.

The Runtime view reports capabilities confirmed for the installed DSH version. Default-model selection and ACP are not assumed when no stable public interface is available. DSH remains host-only. The installed Codex `app-server` stdio capability audit and the guarded first execution lane are recorded in [`docs/V0.8_CODEX_EXECUTION_CAPABILITY_AUDIT.md`](docs/V0.8_CODEX_EXECUTION_CAPABILITY_AUDIT.md); the project remains v0.7.2 until a real UI Task reaches a truthful terminal result.

Workspace metadata and resource bindings are managed by the Platform layer. Removing a workspace removes only the RookieDSH record and never deletes the registered directory.

## Operational Foundation

Tasks belong to Workspaces and use the lifecycle `DRAFT`, `READY`, `RUNNING`, `WAITING`, `COMPLETED`, `FAILED` or `CANCELLED`. `PENDING` is accepted only as a legacy alias and is normalized to `READY`. Runs represent RookieDSH execution attempts and use `CREATED`, `PREPARING`, `RUNNING`, `WAITING_APPROVAL`, `SUCCEEDED`, `FAILED`, `CANCELLED` or `UNKNOWN`; legacy `COMPLETED` is normalized to `SUCCEEDED`. Both state machines are table-driven in Main Process. A Task cannot enter `RUNNING` without an execution-active Run, cannot become terminal while any Run is active, and terminal Task/Run records cannot reopen. Each Task has at most one active Run; retrying creates a new Run record. These records store execution context and lifecycle metadata only; they do not start DSH sessions, Codex threads or model conversations.

The EventBus stores normalized events such as `runtime.started`, `runtime.failed`, `model.online`, `task.created`, `run.started` and `update.completed`. Events include a stable ID and may carry an idempotency key, so replayed native callbacks do not create duplicate audit entries. Event subscriptions are delivered through Main-process IPC to the Control Center only after the durable commit succeeds.

## Update Infrastructure

The Updates view provides check infrastructure for:

- RookieDSH: GitHub Releases for `Rookie502/RookieDSH`
- DeepSeek Harness: installed CLI version and npm registry version

Checks store current version, latest version, release notes, release URL, compatibility status and checked time. RookieDSH itself is never self-updated. For DeepSeek Harness only, the Runtime page can execute a confirmed update through a controlled flow:

```text
Check → confirm → stop runtime → backup package → install → verify → restart
                                      └──────── rollback on failure ────────┘
```

The updater detects npm-global, npx and dsh-command installations. It never changes Workspace metadata, credentials or configuration. Installation and runtime recovery are recorded separately: an installed package whose restart exceeds the update timeout is reported as `SUCCEEDED_RUNTIME_RECOVERY_REQUIRED`, with a manual restart action, rather than as a package-install failure. Update history is stored in `rookiedsh.db`; update preferences (`autoCheck` and `checkFrequency`) are persisted in `config.json`.

## Persistence

The dependency-free JSON document `rookiedsh.db` is stored in Electron `userData`. It is written through a same-directory temporary file, flushed before replacement, with a last-known-good `.bak` checkpoint. The in-memory cache changes only after the durable write completes. Invalid primary files are quarantined as `rookiedsh.db.corrupt-<timestamp>` and recovery tries the backup before creating a fresh database with a recovery event. Schema migration `009-pre-execution-reliability` validates canonical records, normalizes legacy lifecycle aliases and adds Run creation/update timestamps. Earlier migrations `002-resources`, `003-update-history`, `004-runtime-bindings`, `005-endpoint-health`, `006-update-outcomes`, `007-platform-foundation` and `008-operational-foundation` add:

- `runtimeInstances[]`
- `modelEndpoints[]`
- `softwareVersions[]`
- `updateChecks[]`
- `updateHistory[]`
- `runtimeModelBindings[]` containing only runtime, endpoint, native provider, model and sync metadata
- `resources[]`, `bindings[]` and `capabilities[]` for the Platform resource graph
- task and run execution-context metadata
- normalized event entity IDs and severities
- endpoint freshness, model resource states and update installation/restart outcomes

Existing workspace, task, run and event records are preserved when they validate as canonical state. A malformed document is recovered explicitly rather than partially accepted. Deleting workspace metadata is blocked while Tasks or Runs reference it; deleting a Model Endpoint is blocked while Runtime Model Bindings, Workspace bindings or explicit manual bindings reference it. RookieDSH never deletes the real workspace directory.

## Control Center

The Control Center is a right-side overlay BrowserView and does not resize the Harness BrowserView. Its views are:

```text
Overview · Runtime · Models · Workspace · Tasks · Updates · Settings
```

It supports Chinese and English with a persisted language preference. The panel width is persisted and bounded to 320–600px, with a default of 420px.

The Tasks view supports task creation, detail inspection, status lifecycle changes and Workspace/Runtime/Model context selection. It does not expose an execution button.

## Secret Handling

RookieDSH never stores DSH API keys in `rookiedsh.db`, `config.json`, diagnostics, events or update history. The DSH API exposes only credential status to reads. If a credential is set through the native bridge, it crosses one Main-process IPC call into DSH's native credential store and is not persisted by RookieDSH. The UI displays only configured/not configured state.

## Current Limitations

- DeepSeek Harness is the only managed runtime provider.
- RookieDSH endpoint health currently uses the OpenAI-compatible `/models` discovery path; custom headers are not implemented.
- DSH native Provider APIs are tied to the installed RC version. Capability probing reports compatibility warnings instead of assuming future DSH versions have the same shape.
- Unbind removes the RookieDSH mapping only; it does not delete a native DSH Provider, preventing accidental removal of user-managed configuration.
- RookieDSH Electron self-update is not implemented. DeepSeek Harness updates require explicit confirmation and do not update the installer.
- npx rollback restores and verifies the previous package archive, but the unpinned npx resolver may reselect a newer package on a later launch; npm-global installs provide the strongest rollback guarantee.
- Workspace binding has Main/Core APIs, while dedicated binding controls are not yet exposed in the Control Center.
- Tasks and Runs are operational foundation records and do not execute work.
- Agent orchestration, ACP, Codex adapter, model routing and task execution are not implemented.
- DSH's internal headless/session primitives are not treated as a stable external execution API; `RuntimeExecutionPort` remains an unsupported/unknown capability boundary until a public protocol is confirmed.

## Roadmap

- v0.4: resource registries, runtime version visibility and update-check infrastructure.
- v0.4.1: controlled DeepSeek Harness runtime update execution with backup, verification, rollback and history.
- v0.5.0: DSH native capability audit, Runtime Adapter, Provider Bridge and explicit endpoint binding.
- v0.5.1: live endpoint health freshness, compact resource views and reliable runtime update jobs.
- v0.5.2: separated runtime readiness phases, longer update restart recovery, explicit update outcomes and model resource states.
- v0.6.0: Platform Core resource graph, unified platform IPC, workspace management and persisted resource bindings.
- v0.7.0: Task, Run and Event lifecycle services, operational dashboard data and event-driven Control Center refresh.
- v0.7.1: table-driven Task/Run invariants, atomic audit commits, durable/recoverable JSON persistence and side-effect-free Platform projections.
- v0.7.2: separated Runtime output, coordinated Runtime mutations, unified external-text redaction, installed DSH execution capability audit, and the guarded Codex execution foundation.
- Next: attach one Runtime Executor only after a stable structured DSH protocol is confirmed.
- Later: define additional runtime adapters only after their real native interfaces are verified.

## Development

```powershell
npm install
npm run dev
```

Validation:

```powershell
npm run typecheck
npm run build
npm run reliability:test
npm run runtime:batchb:test
```
