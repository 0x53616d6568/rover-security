# System Architecture — Understand Anything dashboard

This page explains how to explore the RoverX system architecture with the
[Understand Anything](https://github.com/Egonex-AI/Understand-Anything)
knowledge graph. The graph is generated from source and committed as data, so
the dashboard needs no LLM or API key to view.

## What is in the repo

| Path | Purpose |
|---|---|
| `.ua/knowledge-graph.json` | Structural graph: files, functions, classes, configs, docs, imports, calls, containment |
| `.ua/domain-graph.json` | Domain view: business domains, flows, and process steps |
| `.ua/meta.json` | Analysis commit hash, timestamp, analyzed file count |
| `.ua/fingerprints.json` | Structural baselines for incremental re-analysis |
| `.ua/.understandignore` | Analysis exclusions (build artifacts, binary evidence, media) |
| `docs/UA_ONBOARDING.md` | Generated onboarding guide built from the graph |

Do **not** commit `.ua/intermediate/`, `.ua/tmp/`, `.ua/.trash-*`, or
`.ua/diff-overlay.json` — these are local scratch. The repo `.gitignore`
already excludes them.

## Launch the dashboard

### Fast path (prebuilt viewer, no install or build)

From the repository root:

```powershell
npx --yes https://github.com/Egonex-AI/Understand-Anything/releases/download/v2.9.8/understand-anything-viewer.tgz .
```

The server prints a line like:

```text
🔑  Dashboard URL: http://127.0.0.1:5173/?token=<token>
```

Open the **full URL including `?token=`**. Without the token the dashboard
shows an access-token gate. The token is generated per run; do not commit it.

### From the plugin source

If the prebuilt viewer is unavailable:

```powershell
cd "$HOME\.understand-anything-plugin"
pnpm install
pnpm --filter @understand-anything/core build
cd packages\dashboard
$env:GRAPH_DIR = "D:\Projectsq\enisolar-rover-security"
npx vite --host 127.0.0.1
```

## What you can explore

### Structural graph

- **Nodes** — files, functions, classes, configs, docs, services, endpoints.
- **Edges** — imports, exports, containment, calls, `tested_by`, documents,
  configures, depends_on, deploys.
- **Layers** — color-coded architectural groups.
- **Guided tour** — an ordered 15-step walkthrough from project overview to
  deployment.
- **Search** — find components by name or by summary.

Current snapshot:

- 160 files analyzed (code, config, docs, markup)
- 344 nodes: 111 file, 166 function, 18 class, 18 config, 31 document
- 719 edges: 161 imports, 191 contains, 173 exports, 94 calls, 45 documents,
  26 related, 11 tested_by, 9 configures, 8 depends_on, 1 deploys
- 7 layers: Management API, Operator Web Console, ESP32 Rover Firmware,
  Security Model & Simulation, Security Research Documentation,
  Configuration & Build, Test Suites

### Domain view

The dashboard detects `.ua/domain-graph.json` and shows the domain flow graph:

- 6 domains
- 26 flows
- 121 steps
- 153 nodes, 156 edges (`contains_flow`, `flow_step`, `cross_domain`)

Domains: Operator Identity & Access; Rover Fleet Management & Binding;
Command & Telemetry Protocol; Live Rover Control & Connectivity; Telemetry
Visualization & Operator Awareness; Security Research & Threat Modeling.

## Regenerating

The graph is an incremental snapshot. Re-run after substantive code changes:

```text
/understand              # incremental: only changed files
/understand --full       # forced full rebuild
/understand-domain       # refresh domain/flow/step graph
/understand-onboard      # refresh docs/UA_ONBOARDING.md
```

Check `.ua/meta.json` for `gitCommitHash`. If it differs from `git rev-parse
HEAD` and project files changed, regenerate before relying on the view.
Substantive source changes should refresh the graph in the same commit.

## Notes and limitations

- The committed graph was generated at `b7f145d`; only `.gitignore` and
  generated `.ua/` artifacts changed afterward, so content is effectively
  current.
- Validation reported 0 blocking issues and 14 orphan-node warnings (nodes
  with no edges); these are documentation/config files with no structural
  relationships.
- The graph describes source structure and documented intent. It does **not**
  prove hardware behavior — see
  [`firmware-dashboard-todo.md`](firmware-dashboard-todo.md) for bench
  verification still outstanding.

See also [`UA_ONBOARDING.md`](UA_ONBOARDING.md) and the root
[`README.md`](../README.md).
