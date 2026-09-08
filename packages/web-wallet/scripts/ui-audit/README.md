# Web wallet UI audit

Maintain each flow in `../ui-capture/plans/**/*.json`. Its interaction steps define the screenshots; its `audit` metadata declares profile membership, fixture limits and supporting requirements. The audit generates environment cells, screenshot inventories, requirement mappings and current test hashes from those files. Do not commit generated catalogs or refresh test hashes by hand.

`profiles.json` defines shared environments, external gates and four selections:

| Profile | Use |
| --- | --- |
| `smoke` | Nine representative phone/desktop flows, without recordings. Use for routine regression checks. This can never grant final acceptance. |
| `full` | All full-audit flows at the phone preferences and explicit desktop, inset and breakpoint cases. |
| `design-corrections` | The affected-flow selection for the eight web-wallet design corrections. |
| `bounded` | The original nine fixture-tooling flows across phone environments. |

The full and design-correction selections preserve their previous environment and recording requirements. They require explicit source approval when frozen. Counts come from generation; this README does not maintain a second inventory. These are local fixture runs, not proof of live transactions or physical-device behavior.

## Preview a selection

From `packages/web-wallet`, with the repository root in `AUDIT_ROOT`:

```sh
AUDIT_ROOT=$(git rev-parse --show-toplevel)
pnpm ui:audit catalog --profile smoke --worktree "$AUDIT_ROOT" --output /tmp/wallet-audit-preview/catalog.json
pnpm test:ui-audit
```

The catalog command validates current checkpoint and test references and emits planned counts. It does not build, capture, approve a source or create a frozen manifest. Use a new output directory for each invocation. `--spec FILE` remains supported by preflight/freeze for existing standalone specifications; maintained profiles use `--profile NAME`.

## Change a flow

1. Edit the existing flow's steps, using role/name locators where practical. `ui-capture/plan.mjs` supplies the shared locator and action runner. Wait for the intended state before its named screenshot; a filename is not a readiness check.
2. Update that file's `audit.checks` only when the requirement or its checkpoint meaning changes. `files` references checkpoints in this flow. `also` declares required checkpoints in another flow. A subset omitting that other flow does not claim the combined requirement.
3. Reference supporting tests by `path` and, where useful, `name`. Moving a test or changing its behavior may require updating the reference; editing its contents or moving its lines does not require a hash refresh. Generation checks named declarations; only a separately recorded test run proves execution.
4. Select environments through `audit.profiles`. `phones` expands the shared phone group. Add an explicit desktop/inset environment where the flow needs it. One profile may select only one definition for a given flow ID. Alternate entry plans can use `checksFrom` to share the original flow's requirements without copying them.
5. Run `pnpm test:ui-audit` and preview the affected profile. Run relevant behavioral tests and capture the changed flow before reviewing its images. Check route reachability and state meaning as well as geometry.

For example, a flow can include:

```json
"audit": {
  "id": "example",
  "evidenceClass": "fixture-ui",
  "limitations": "Local fixture only; no live submission.",
  "profiles": { "smoke": ["390x667-dark"], "full": ["phones"] },
  "checks": [{
    "id": "example-ready",
    "description": "The ready state exposes the confirmation control.",
    "files": ["ready.png"],
    "tests": [{ "path": "packages/web-wallet/test/example.test.tsx", "name": "waits for readiness before confirming" }],
    "limits": "A screenshot establishes visible presentation, not transaction completion."
  }]
}
```

`requirements.json` contains the existing behavior-only or externally verified requirements that have no screenshot mapping. Keep those explicit: a nearby screenshot must not turn them into visual evidence. The original 274 requirements and 13 Phase 0 regressions remain represented across flow metadata and this file. Source hashes, line numbers, original PR bookkeeping and completed-audit history are not maintained there.

## Freeze and capture

Build private dependencies first. Preflight compares two clean worktrees and their declared compiled runtime inputs:

```sh
pnpm ui:audit preflight --profile full --worktree "$AUDIT_ROOT" --compare-worktree /tmp/matching-wallet-root --output /tmp/wallet-audit-preflight/result.json
pnpm ui:audit freeze --profile smoke --worktree "$AUDIT_ROOT" --output /tmp/wallet-audit-run/manifest.json
pnpm ui:audit run --manifest /tmp/wallet-audit-run/manifest.json --cell contacts/390x667-dark --worktree "$AUDIT_ROOT" --port 5786 --output /tmp/wallet-audit-run/contacts --browser-cache /absolute/private/browser-cache
```

For `full` or `design-corrections`, freeze also requires `--approval /tmp/source-approval.json` containing `{ "commit": "<exact SHA>", "owner": "<name>", "reference": "<review/release record>" }`. Approval is supplied externally and bound to the clean source; it cannot be embedded in flow configuration. A smoke run has `pre-final-implementation` scope even if all its cells pass.

The generated manifest embeds exact plan definitions, source commit/tree, input hashes, generated requirements and their source identities, runtime inventories, cells and required media. Every run checks source and runtime inputs before and after capture. A changed plan, test, fixture, source or compiled input requires a new manifest. Old receipts cannot satisfy it. Freeze generates test hashes from the files actually used by that source.

The runner uses the existing guarded capture command. Failed attempts remain failed; retry into a new directory and explicitly select the successful receipt. It does not infer ownership or discover old results recursively. Outputs are new files outside repositories under `/tmp`.

## Inspect and aggregate

```sh
pnpm ui:audit aggregate --manifest /tmp/wallet-audit-run/manifest.json --run-root /tmp/wallet-audit-run/contacts --output /tmp/wallet-audit-run/partial.json --template /tmp/wallet-audit-run/inspection-template.json
```

Repeat `--run-root` for every intended cell and supply `--inspections FILE` when reviewing the complete selection. Partial output exits 1 and retains missing coverage. Each screenshot and required recording needs its own inspection bound to the receipt, report and media hashes. Use report-relative filenames and timestamps after capture completion. Record actual visual scope, scroll limitations, sampled recording intervals and any exact-byte reuse from personally viewed images.

Aggregation rejects missing/duplicate/unexpected cells, unsuccessful steps, isolation violations, changed inputs/media, missing screenshots, document overflow and out-of-viewport sheets. Source identity and generated requirement bindings are checked independently of visual verdicts. Hashes prove identity, not legibility or behavior. `assertionCoverage` projects only explicitly mapped media; test references are not test results.

`localEvidenceComplete` requires all selected runtime and inspection evidence. `finalAcceptance` additionally requires final scope and all nine external gates. Device, design, live operations, deployed origin/policy, preview prerequisites and hosting remain separate. The tool does not publish reports or grant these approvals.

## Historical reports

[Archive](archive/README.md) identifies the immutable inputs for the completed audits and the retained before/Figma/after report configuration. Those reports and receipts keep their original commits and hashes. They are not inputs to maintained smoke/full profiles, and ordinary flow changes do not update them. Use the tools and source recorded by an old report to reproduce that audit. Do not relabel it as current coverage.
