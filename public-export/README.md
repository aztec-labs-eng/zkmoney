# Public wallet export

`node public-export/build.mjs OUTPUT_DIR` produces the complete public source tree from the current private commit and the pinned `vendor/oxide` submodule. Use a new directory outside the source checkout. Both checkouts must have no tracked changes, the Oxide checkout must match the private gitlink, and every overlay file must be tracked. The exporter uses Git's tracked file list, so untracked build output, credentials, and local files cannot enter the export. The generated `EXPORT-MANIFEST.json` records the source commits and selected package roots.

The wallet closure starts at the browser wallet and auth web app. Private backend and E2E test dependencies, their environment suites, and test files that import those services are omitted from the public package manifests and tree. The Oxide closure starts at the wallet client, relayer, enclave signer, proxy, and resolver. `manifest.json` names the approved package sets and the non-package source roots: L1 contracts, the enclave systemd units, and the Noir sources needed by Oxide's binding generator and the circuit verifier. A new workspace dependency outside either approved set stops the export for review.

The `overlay/` files are public-owned files reconciled from `zkmoney-public`: license and notice, release workflow, mainnet examples, font licenses, and the circuit verification script. The public root `package.json` is generated from the private root manifest; `publicRootScripts` in `manifest.json` selects its scripts. `retired-public-paths.json` lists approved deletions from the current public tree, including old Oxide files. `check-public-only.mjs` stops a sync if the public repository adds any other file that the export would delete. The Nitro gitlink is restored separately. Review the overlay and retirement list when public `main` changes.

Run locally:

```sh
scratch_dir=$(mktemp -d)
git submodule update --init vendor/oxide
node public-export/build.mjs "$scratch_dir/export"
git clone https://github.com/aztec-labs-eng/zkmoney-public.git "$scratch_dir/public"
node public-export/check-public-only.mjs "$scratch_dir/public" "$scratch_dir/export"
```

The generated tree has no Git metadata. To inspect its exact change against public `main`, copy it into a clean public checkout with `rsync -a --delete --exclude=.git`, stage the files, then restore the nested `nitro-validator` gitlink at the SHA in `EXPORT-MANIFEST.json` with `git update-index --add --cacheinfo 160000,SHA,vendor/oxide/l1-contracts/lib/nitro-validator`. The local preview branch does this without pushing.

`.github/workflows/prepare-public-export.yml` is manually dispatched from `next` only. The export job requires approval in the `release-production` environment. Its default path generates an artifact and a staged diff without pushing a branch. The `stage_private_branch` input commits the generated tree on top of public `main` and pushes `export/wallet-<source-sha>` to the private `obsidion-wallet` repository for review. This branch has public-repository ancestry and is not a PR against private `next`. The push uses a GitHub App installation token created from the environment's `DEPLOYER_APP_ID` and `DEPLOYER_APP_PRIVATE_KEY` secrets; `OXIDE_SUBMODULE_PAT` grants checkout access to the private Oxide submodule. The workflow does not push to `zkmoney-public` or open a public PR. A later public release requires a separate reviewed push and draft PR.

The relayer build invokes Oxide's pinned `generate-types.sh` instead of copying its binding generation. It needs `@aztec-labs/builder` from the exported root installation and the four pinned Oxide Noir contract sources. The enclave host export contains the proxy source and three systemd units; the EIF is still built by Oxide.
