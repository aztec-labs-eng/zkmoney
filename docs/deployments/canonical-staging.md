# Canonical staging releases

The desired deployment workflow supports `target: canonical-staging`. This target retains `https://wallet.staging.zk.money/`, the `staging-v5` profile, the `staging.zk.money` passkey RP and `https://account.staging.zk.money`. The admission gate stays enabled. Generation targets keep their separate host and test-account restrictions.

## Release inputs

Oxide builds the request from a saved plan. The request pins the wallet Git revision, profile bytes and checksum, source portal and manifest, artifact catalog, storage destinations, AWS account and region. It also records the previous S3 checksums, ETags and version IDs, CloudFront configuration, proxy revision and code, running account task definition and image digests, database parameter version and public registration authority.

The existing CloudFront viewer store can be used without creating a new secret. Set `viewerAuthorization.service` to `cloudfront-kvs`, pin its ARN, `basic-auth` key, ETag and canonical viewer-function name. The publisher checks the live function association and checks the ETag before and after reading the credential. Alternatively, set `viewerAuthorization` to a version of `/obsidion/staging/web-wallet/CANONICAL_VIEWER_AUTHORIZATION`. Store the complete Authorization header value in this SecureString parameter. The publisher reads that version and sends the value only to the wallet origin. A 401 response fails the check. The request contains the parameter reference, not its value.

Pin `nodeAuthorization` to the staging node URL and a version of `/obsidion/staging/common/AZTEC_NODE_API_KEY`. Compatibility checks and the wallet build use that credential. It does not enter the saved request as a value and is never sent to a different node URL.

The account service must retain its staging tier database at `/obsidion/staging/account-service/DATABASE_URL`. The publisher checks the task configuration and parameter version without reading the database secret value. It does not run migrations, create a schema, change test mode or roll the account service. A service or database change requires a separate plan and compatibility review.

## Historical contracts

`artifacts` maps each historical Aztec class ID to an HTTPS URL and SHA256 checksum. Use immutable public artifact objects. The resolver verifies both the bytes and computed class ID before registration. It selects artifacts by the source instance, including tokens, ClaimFPCs and SIPA broadcasters. A missing artifact fails; it does not substitute the current class.

The deployment admin account is private and may have no public instance. Its standard initializerless class is still checked; it is not a user-facing contract. All user-facing instances require matching on-chain classes.

The compatibility preflight checks every profile version and each same-rollup manifest tuple. It checks the retained account factory and the current ClaimFPC's existing configuration hash and fee balance. It does not reconfigure the ClaimFPC with the current builder. Sign-in reads historical factories and verifies the registered L1 account and L2 metadata before adoption. Source operations select the ClaimFPC that the source deployment names.

Legacy source tuples use the public Oxide legacy APIs for recovery-address prediction, original consent signatures, four-field registration proofs and broadcaster calls without operation conditions. New source tuples retain recovery commitments and conditional calls. Recovery and self-sweep use the source protocol; a new wallet build does not upgrade an existing address.

Deploy a release with the current profile first. Its build stamp declares `profileCompatibility: history-v1`. A later release can append a profile version and move `current` only when that compatibility release is already the observed baseline. Historical entries and shared identity fields must remain unchanged.

## Merges to next

A merge to `next` that changes the wallet sources publishes this target again. Only a push to `next` composes a request. A run that an operator starts by hand must supply a reviewed request, because that operator chooses the branch, and an empty request would publish that branch through somebody else's approved release. The workflow and the composer both apply this rule. The merge does not compose new release inputs. It reads the canonical lock, loads the request that the last completed release saved, and keeps every approved value in it: the artifact catalog, the browser RPC pin, the profile bytes, the registration authority, the account API references and the viewer and node credential references. It replaces the Git revision with the merged commit, observes a fresh baseline for the conditional writes, and drops any `supersedes` from the release it cloned. A merge refuses any target except `canonical-staging`.

The first merge after this behavior lands fails, because releases before it saved no request. It reports that the last release saved no request. Dispatch one reviewed release from a branch that contains this behavior, because only that code saves the request. A rerun of an older release does not store one. Later merges then publish without an operator.

A merge also fails when no release owns the target, when the last release is unfinished, when the saved request does not hash to the request identifier that the lock names, or when another release completes between the two reads. Each failure stops before any write.

The hash binds the request to the lock. It does not prove that a person approved the request. A writer who can change objects in the wallet bucket can write a request and the lock that names it, and a later merge then carries those values forward. IAM controls that write access; the release lock does not replace it.

A merge accepts the cloud state it finds. It does not compare the distribution configuration, the proxy revision or the account task images against the last approved release, because a backend deploy changes them between releases. The approved identity pins still apply: the publisher checks the registration authority, the account test mode, the tier and the database parameter against the reviewed values, and it still refuses a change that happens during publication. Review an infrastructure change before you merge; the canonical lock does not block a Terraform apply.

## Publication and recovery

The publisher saves every release object under its content hash, then writes an immutable request journal. It also saves the request itself beside that journal, so a later merge can clone its approved values. It takes the canonical S3 lock with a conditional write. It verifies assets before it changes the profile or HTML entrypoints. It saves previous mutable bytes under `releases/rollback/<request-id>/`. It verifies origin bytes and authenticated CDN delivery before it marks the lock complete. Existing assets remain available to open tabs.

The SQLite WASM and worker files use shared URLs. Their bytes must remain unchanged. A future runtime update must introduce versioned URLs before it can change this pair. The canonical publisher retains the proxy function; proxy changes require a separate reviewed plan.

Rerun the same saved plan after an interruption. The producer reloads the exact saved release objects, so a changed rebuild cannot replace them. A completed retry verifies the release and writes no bundle object. A release that ran before the publisher saved requests writes its saved request on the retry, and nothing else. Missing saved bytes, a changed environment or a concurrent object write stops the release.

If the original request cannot continue, capture a fresh baseline and create a residual plan with `supersedes` set to the observed request ID. This is an explicit ownership transition. It accepts only the exact observed lock and object versions. It retains both journals and rollback copies. An older request cannot resume after this transition.

For a compatible rollback, create another saved release using the required application code and all profile history accumulated so far. Keep funded source tuples, artifacts and account identities. A rollback must not delete a profile version or rewind an on-chain registration pointer. Use the residual-plan procedure if the previous release is still pending.

The ordinary wallet and manifest publishers refuse canonical staging writes once a saved release owns the target. Writers that use an older checkout or direct AWS access must be disabled or coordinated before deployment. Conditional writes and saved baselines detect their changes; the release lock does not replace IAM controls.

## Validation boundary

Local tests cover class and checksum mismatches, historical identity recovery without a populated device cache, source sponsorship and exits, retained API/database checks, authenticated stamp failures, conditional writes, interruptions, exact-byte resume and residual plans. A full browser canary with existing staged accounts, funded deposits and old paylinks remains a release acceptance check. These code changes do not authorize a live deployment.

## Browser RPC continuity

Use `l1RpcOverrideSha256` in a canonical request to retain a reviewed browser L1 RPC override from `WEB_WALLET_L1_RPC_URL`. The workflow verifies the SHA-256 checksum before the build. The build records the actual override checksum in `build-target.json`; publication verifies that checksum against the request. Keep credentials out of the request and logs. Without a pin, a desired release uses the profile RPC. Check this choice before adoption because a provider change can stop deposit discovery.
