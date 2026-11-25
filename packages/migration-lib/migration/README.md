# Migration source artifacts

The inter-rollup migration tests of a later release run this release as a source: an old deployment that users migrate from. This directory builds the artifact that the migration tests run.

- `build-source-artifact.sh <commit> <output directory>` checks out the commit in a clean worktree, builds it with `pnpm bootstrap` and the commit's own Aztec toolchain, stages it, checks it, and packs `oxide-source-<commit>-<platform>.tar.zst` with its sha256.
- `stage-source-artifact.sh [--from-checkout] <built checkout> <stage directory>` stages the source runner (`yarn-project/end-to-end/src/migration_runner`) with its own Node, its toolchain's `forge`, the compiled circuits and the Barretenberg reference strings. It then starts the runner with only the artifact's own tools on its environment. `--from-checkout` stages the code under test for the current-code source.
- `.github/workflows/migration-artifacts.yml` builds and publishes the artifact of each `prod/v*` or `migration-test/*` tag, or of a tag or commit that a manual run names. A `migration-test/*` tag publishes a commit before it reaches `main`. It never replaces a published artifact.

The runner speaks the versioned protocol of `packages/migration-lib`. The runner of this release speaks protocols 1 and 2, and the artifact manifest lists both. The source entry names the protocol, and the migration tests send every request in it. `build-source-artifact.sh` prints the highest protocol of the manifest. Protocol 2 lets the destination name the executor of a refund. The migration tests pin each source by its commit and by the sha256 of its artifact.

## Status: no runner to stage

The wallet cannot build a source artifact yet, so `build-source-artifact.sh` refuses and the workflow fails at its build step. Three things are missing:

- **The runner.** Oxide deleted `yarn-project/end-to-end/src/migration_runner` (`main.ts`, `source_runner.ts`, `prepare_crs.ts`, `jest_globals_shim.ts`) in oxide#1678, together with the end-to-end helpers it runs on: `test_utils/portal`, `test_utils/rollup/rollup_setup.ts`, `test_utils/inter_rollup/cutover.ts`, `test_utils/l1/l1.ts` and `test_utils/aztec_node_rpc.ts`. The wallet has no copy.
- **Staging for the wallet layout.** `stage-source-artifact.sh` reads `aztec-toolchain.sh`, stages `yarn-project/` and `noir-projects/*/target`, finds solc through `yarn-project/node_modules/@aztec*/l1-artifacts`, and checks the stage with `yarn-project/migration-lib/dest/check_artifact.js`. None of these paths exist in the wallet.
- **One publishing location.** `sources.json` takes every artifact from `artifactBaseUrl`, Oxide's `migration-sources` release, where the published `oxide-v1-aztec-v5` artifact lives. The workflow publishes to the `migration-sources` release of the repository it runs in.
