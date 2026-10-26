# CI result reuse

`@obsidion/ci-runner` fingerprints the existing package plan, including each package's declared dependency closure, actual source bytes, manifests, lockfile, shared scripts, workflow recipes, the Oxide gitlink, Node/OS/architecture, and runtime context. It never narrows the original PR diff. A separate version-1 envelope retains the version-6 plan so workers can restore or rebuild prerequisites removed during hosted planning.

Passing package tasks and complete environment capabilities are reusable for seven days. Postgres, SDK sandbox, FPC, shared E2E, and front-core environment tests use their graph-owner closures. A group is recorded only after its entire reusable workflow succeeds; individual tests inside a group are not cached separately. Repository invariants, Terraform, and desktop checks always follow ordinary planner selection.

CI caching requires configured S3 access and an immutable runtime context. Without either, CI executes the selected work without caching. Protected pushes to `main`, `next`, and `alpha`, plus the default-branch nightly run, can publish shared S3 results and build artifacts. PRs receive read-only shared access. Small PR-local result/failure snapshots use GitHub's [merge-ref cache isolation](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#restrictions-for-accessing-a-cache) while S3 access is available; PR results never become trusted S3 objects. Cache snapshots accumulate results without renewing their original timestamps. Draft `workflow_dispatch` runs can consume shared results but do not publish PR snapshots.

A result-only PR build receipt can skip a fully cached job. When another task must run, its required outputs must be restored from a digest-verified artifact or rebuilt. Missing, corrupt, oversized, unsafe, or unsupported outputs cause execution. Explicit output declarations live in `.github/ci-cache.json`; the generic engine recognizes simple `dist` builds and pure no-emit builds. Unknown-output builds rerun whenever package execution needs materialization. Ignored dotenv files, mutable Vite profiles, dirty vendor source, unresolved workspace dependencies, and unknown planner inputs disable affected reuse. Declared generated vendor outputs do not count as source changes.

Failures quarantine their exact fingerprint. Shared S3 markers are monotonic: a delayed successful publisher cannot remove them; changing an input or rotating the runtime context creates a new key. Preserve `failures/` objects when expiring S3 artifacts and results. A failed workflow conservatively quarantines its selected members, including planned hits that a worker may have rebuilt. This deliberately sacrifices reuse for a known flaky input. PR snapshots are best effort: overlapping saves can lose newer local failure evidence despite workflow cancellation, so that monotonic guarantee does not extend across PR snapshots. Cache transport failures force ordinary execution, and publication is best effort outside the required gate. Nightly CI selects the full graph and reruns tests and environment suites; it can reuse build artifacts. Manual `fresh` dispatch reruns selected verification.

## Configuration

The default mode is `observe`: all selected work executes, and the envelope reports `wouldHit`, `hit`, and each non-cacheable `reason`. No AWS resources or GitHub variables are created by this change.

| Repository variable   | Meaning                                                                                                                                                                       |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CI_CACHE_CONTEXT`    | Required immutable runtime revision: include Gantry AMI, Foundry/Aztec/native toolchains, container images, and external fixture/config revisions. Bump whenever any changes. |
| `CI_CACHE_URL`        | Required `s3://bucket/prefix` to enable CI caching, including PR-local receipts.                                                                                              |
| `CI_CACHE_MODE`       | `observe` initially; set `reuse` after reviewing hit/miss behavior. Any other value observes.                                                                                 |
| `CI_CACHE_READ_ROLE`  | Read-only OIDC role available to the CI reader jobs, including PR finalization.                                                                                               |
| `CI_CACHE_WRITE_ROLE` | Separate OIDC role restricted by IAM trust to protected branch subjects.                                                                                                      |
| `CI_CACHE_REGION`     | Bucket region; defaults to `eu-west-2`.                                                                                                                                       |
| `CI_CACHE_ENV_KEYS`   | Comma-separated additional behavior-affecting environment variable names; expose the corresponding values consistently to planner and workers.                                |

Behavior variables with `VITE_`, `PXE_`, `OXIDE_`, `AZTEC_`, `NOIR_`, `NARGO_`, `BB_`, `TEST_`, `E2E_`, `VITEST_`, and `PLAYWRIGHT_` prefixes, plus Node options, locale and timezone, enter an environment digest. Values are not serialized. Workflow-defined settings are also covered by recipe bytes. Environment-backed suites use the hosted context and complete workflow outcome, so external inputs and Gantry revisions must be represented in `CI_CACHE_CONTEXT`; they are not discovered from a skipped runner. Vite consumers additionally include commit and dirty metadata.

Before rollout, provision a private, encrypted dedicated S3 cache bucket and separate read/write roles. The reader needs bucket-level `s3:ListBucket` so a missing quarantine object returns 404 rather than 403, plus prefix-scoped `s3:GetObject`. The writer also needs prefix-scoped `s3:PutObject`; no CI role needs delete access. SSE-S3 avoids extra KMS permissions; an SSE-KMS bucket also requires the appropriate key permissions. IAM trust must independently deny PR subjects access to the writer role; application checks are not the security boundary. Existing GitHub environment trust subjects require equivalent protected-ref enforcement. Retain artifacts/results long enough for the seven-day receipt window, abort incomplete uploads, and keep failure markers. Do not store secrets in build outputs.

Start in observe mode, run a full protected-branch warm-up, inspect envelopes and staged results, then enable reuse. Compare runner queue time, executed task counts, and end-to-end PR time before changing Gantry capacity. A warm unaffected capability should allocate no Gantry runner. A unique PR dependency output may still need rebuilding on a partial hit. This implementation does not split individual E2E suites further or replace the existing Noir/pnpm caches.

## Local checks

Use Node 22.23.4 or later and pnpm 9.14.4. No AWS access is needed for tests; S3 transport tests use an injected fake command runner.

```bash
pnpm --filter '@obsidion/ci-runner...' -r --if-present run build
pnpm --filter @obsidion/ci-runner test
pnpm graph:check
node --test scripts/ci-plan.test.mjs scripts/check-package-graph.test.mjs
```

For offline local validation outside GitHub Actions, set `CI_CACHE_URL` to a directory outside tracked inputs, `CI_CACHE_CONTEXT` to a local toolchain revision, `CI_CACHE_MODE=reuse`, and `CI_CACHE_WRITE=true` with `CI` unset. `node --experimental-strip-types scripts/ci-cache.ts prepare --plan plan.json --out envelope.json` previews reuse; the corresponding `run --plan plan.json` executes it. Envelopes and scratch files should live under `.context/` so they do not change their own source fingerprints. Fingerprints use Git's tracked and non-ignored inventory; ignored local source or scratch tests are outside that contract.
