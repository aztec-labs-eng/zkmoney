# Migration source artifacts

The inter-rollup migration tests of a later release run this release as a source: an old deployment that users migrate from. This directory builds the artifact that the migration tests run.

- `build-source-artifact.sh <commit> <output directory>` checks out the commit in a clean worktree, builds it with `pnpm bootstrap` and the commit's own Aztec toolchain, generates the E2E runtime and builds Oxide's e2e harness on it, stages it, removes the worktree, checks the stage without it, and packs `oxide-source-<commit>-<platform>.tar.zst` with its sha256.
- `stage-source-artifact.sh [--from-checkout] <built checkout> <stage directory>` stages the source runner (`packages/app-e2e/src/migration_runner`), which runs with tsx, with its own Node, its toolchain's `forge` and solc, and the Barretenberg reference strings. It then starts the runner with only the artifact's own tools on its environment. A release stage holds a copy of what the runner reads, which `runner-files.mjs` lists: the workspace packages `packages/app-e2e` reaches, the pnpm store entries they reach, the root manifests and Oxide's compiled Noir targets, in the checkout's layout, with no link out of the stage. A release stages a committed tree. `--from-checkout` stages the code under test for the current-code source: the artifact links the checkout, so it runs only where it was staged.
- `.github/workflows/migration-artifacts.yml` builds and publishes the artifact of each `prod/v*` or `migration-test/*` tag, or of a tag or commit that a manual run names. A `migration-test/*` tag publishes a commit before it reaches `main`. It never replaces a published artifact.

The runner speaks the versioned protocol of `packages/migration-lib`. The runner of this release speaks protocols 1 and 2, and the artifact manifest lists both. The source entry names the protocol, and the migration tests send every request in it. `build-source-artifact.sh` prints the highest protocol of the manifest. Protocol 2 lets the destination name the executor of a refund. The migration tests pin each source by its commit and by the sha256 of its artifact.

## Publishing

`sources.json` takes every artifact from `artifactBaseUrl`, Oxide's `migration-sources` release, where the published `oxide-v1-aztec-v5` artifact lives. The workflow publishes to the `migration-sources` release of the repository it runs in, so an artifact the wallet builds is listed only once it is copied to that release, or once the list takes each artifact's own location.
