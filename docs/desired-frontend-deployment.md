# Frontend releases from Oxide desired state

Oxide can request a staging frontend release through `deploy-web-wallet.yml`. The request fixes the
frontend commit, profile snapshot, profile ID, version ID, Oxide portal and manifest URL. The
workflow builds a new bundle and uses the existing publication script to update the frontend and its
service proxy.

The desired request contains public configuration only. The Oxide planner keeps RPC credentials and
signing keys out of the saved request. The frontend repository continues to own its build settings,
deploy role, hosting resources and proxy secrets.

## Compatibility before deployment

The Oxide planner calls `packages/backend/scripts/desired-preflight.ts` from a clean checkout at the
declared frontend revision. This tool reads the live L1 and Aztec state. It checks the account
factory, account service authority, token and broadcaster classes, and the existing ClaimFPC
configuration. The ClaimFPC must have fee juice. The tool uses the same configuration builder and
comparison function as the backend deploy command.

A different ClaimFPC configuration requires a separate backend contract deployment. Do not suppress
the preflight error or change the profile hash to conceal it. Build the required contract
configuration, record its address and class in a new profile version, and generate a new Oxide plan.

The optional KMS allowlist helper uses the account service's existing KMS signer. Its `inspect`
operation checks the public key and chain ownership without signing. Its `apply` operation adds the
planned FPC funder as a beneficiary and checks the result on chain.

## Saved frontend request

The planner supplies `desired_request` and `desired_request_id` to the existing staging workflow.
The request ID is the SHA-256 of the serialized request identity; the observed baseline is excluded
so that a retry identifies the same release. The request carries a compressed copy of the public
profile snapshot.

Before the build, the workflow checks its source revision and the current hosted profile and bundle
stamps against the reviewed baseline. Vite reads the exact snapshot and checks its SHA-256. The
resulting `build-target.json` records the source revision, request ID and profile checksum.

Before publication, the workflow checks that the Oxide manifest contains the selected portal. It
preserves every existing profile version without changes and writes the new document with an S3
conditional request. A concurrent profile edit fails the write. It then waits for the exact profile
bytes to reach the public URL and runs the normal frontend publication script. The existing staging
deployment concurrency group covers the whole workflow.

A failure after profile publication can leave the new profile public while the old bundle is still
hosted. Inspect the workflow and the two public stamps before retrying the same request. A completed
profile write is recognized by its checksum. The workflow does not restore a previous profile
automatically.

## Operator requirements

The frontend revision and workflow ref in Oxide desired state must identify the same commit. The
workflow must be available in this repository. The operator needs GitHub Actions dispatch access,
Oxide staging credentials, and a separate wallet staging profile for the KMS registration owner.

Browser acceptance remains a separate check after publication. Test account registration, deposit,
private transfer and withdrawal through the hosted frontend. A green bundle build or matching
deployment stamp does not prove these user flows.

## Account API image evidence

Desired backend builds use an immutable tag that contains the source commit, GitHub run ID, and run
attempt. The build writes producer evidence only after a new build and push succeed and ECR reports
the build's digest. The evidence records the repository, workflow, source commit, Oxide submodule
commit, generated artifact hash, lockfile hash, Dockerfile hash, and image digest.

Oxide accepts this image only when the evidence belongs to a successful dispatch of the pinned
workflow revision and its digest matches ECR. A source SHA tag alone is insufficient. Evidence is
retained for 90 days. Missing or expired evidence requires another build. If a push succeeds but
evidence publication fails, rerun the workflow: the new attempt uses a new tag. The old image is not
certified from its tag.

## Initial publication

A new profile or generation build stamp can return HTTP 403 or 404 before publication. The planner
and workflow read the corresponding S3 object under the expected staging account. Only `NoSuchKey`
proves absence. An access error, or an existing object that the public URL cannot deliver, blocks
publication. Public delivery checks remain required after the write.

## Canonical production

The `canonical-production` target retains the account API and database at `account.zk.money`, the `prod-v5` profile history, the existing service proxy and the passkey RP `auth.zk.money`. The planner verifies the production account, Ethereum mainnet, viewer authorization, live service identity, historical artifacts and immutable browser runtime files. It rejects staging endpoints and account-service test mode. A pinned browser RPC checksum must match the production build secret.

Publish through `deploy-canonical-production.yml` from an immutable `vX.Y.Z-desired` tag. The existing Release Prod workflow creates this tag with `release_mode=desired` after its approval gate; the selected source must be on `next`. A desired tag does not trigger the legacy production release workflow. The canonical workflow checks the request digest, target, source revision and tag before the build. Publication uses the production environment and the shared `deploy-web-prod` concurrency group.

Adopt the current profile with the compatible wallet before changing its current version. After adoption, verify returning-user unlock, clean-browser recovery, historical balances and exits. A protocol upgrade adds a profile version and retains the old versions and services. A partial publication resumes from its saved journal and exact object bytes; do not start an unrelated publisher to clear a failed run.
