# Playground periphery infrastructure

`shared` owns the playground VPC, ALB, ECS cluster, Postgres instance, ECR repository, and the periphery storage. Keep the existing state key, `iac/envs/plyg/foundation/terraform.tfstate`, and the `playground` deployment environment. Apply the foundation before preparing a resolver.

## Shared facts

Read `/obsidion/plyg/facts/foundation` in the playground account:

| Field | Consumer |
| --- | --- |
| `etherplan.{table_name,bucket,kms_key_arn}` | Keyless dry planning only. The l1-deployer scopes its records to `plyg-<name>`. |
| `catalog_bucket` | Private deployment records and assignment pointers under `playgrounds/plyg-<name>/`. |
| `manifest_bucket`, `manifest_origin`, `manifest_distribution_id` | Publish and serve `manifest/` objects. The shared relayer publisher owns `https://cdn.plyg.zk.money/manifest/v6/playgrounds/rollups/<rollup>/releases.json`. |
| `edge_certificate_arn` | The us-east-1 wildcard certificate for `cdn.plyg.zk.money` and `resolver-<name>.plyg.zk.money`. |

The catalog and manifests share a versioned bucket. CloudFront can read only `manifest/`; it cannot read private records. The per-app profile CDN and its current pointer are unchanged. Publication must wire the per-app `/manifest/` route or publish the app objects to the existing per-app origin as part of that stage.

The playground account does not hold the protected apply backend, source-owner keys, or their signer locks or journal. Before any owner apply, the source operator must provide the separate protected binding. Do not reuse the dry-plan backend for it or grant playground credentials access to it.

## Prepare, then start a resolver

Both phases use `deployctl infra deploy --target playground/<name>` and the existing app state. Without `TF_VAR_playground_resolver`, a legacy playground gets no resolver resources.

1. Set `TF_VAR_playground_resolver` to `{}`. This creates the route and runtime prerequisites, but no task definition or service. The existing seed and database bootstrap steps create the resolver keys and a separate Postgres DB/login. The task's circuit key lives at `resolver-service/CIRCUIT_PRIVATE_KEY`; the deployment-only L1 metadata signer lives at `resolver-operator/OPERATOR_PRIVATE_KEY`. Paths here are relative to `/obsidion/plyg/deployments/<name>/`. Restore a missing key from the existing deployment; do not replace it silently.
2. Derive the operator address from `OPERATOR_PRIVATE_KEY` in the authorized job (the l1-deployer uses viem's `privateKeyToAccount`). Share only the public address for Sepolia ETH needed by the metadata registration. Supply the same address as `operator_address` below. The circuit key gives the public key for the registration and is not the metadata signer. Supply the deployed operator L2 account with the operator release. Neither funding nor registration runs in Terraform.
3. Build from the periphery contracts' source cut with `deployctl backend prepare --target playground/<name> --services resolver-service`. The builder ignores `IMAGE_CONTEXT` and checks the Oxide pin and tracked files before and after freezing the checkout. It pushes `resolver-service-<full-source-commit>` to the shared ECR repository. Record its registry digest. Set `TF_VAR_playground_resolver` to JSON of the form `{ "runtime": { ... } }`, with the deployed `name_registry_address`, `resolver_address`, nonempty `deposit_token_addresses`, `operator_address`, `source_commit`, and `image_digest`. Terraform compares the digest against the immutable source tag before starting the task.

Before the serving apply, deployctl reads those six fields from the same private plan it will apply. It saves them to `playgrounds/plyg-<name>/infra/resolver-runtime-input.json` in the versioned `catalog_bucket` and logs the S3 version. On a partial apply, retrieve that version and pass its JSON back as `TF_VAR_playground_resolver`. Neither this input nor the runtime SSM fact declares an active release. Subsequent app infra applies must carry the pinned runtime forward. An apply that omits it checks both the exact ECS service and task family and stops if either is live or unknown.

The resolver runs in local mode with Postgres and `memory:` rate limiting. There is one private task with no application AWS role. The ALB accepts CloudFront origin-facing traffic; the resolver rule also requires its own CloudFront-injected `x-origin-verify` header and host. CloudFront forwards its generated `CloudFront-Viewer-Address` and both CCIP Read forms without caching. The task security group accepts resolver HTTP only from the ALB. ECS will stop the old task before serving the new one. Expect downtime and a fresh in-process rate bucket during replacement. Resolver listener priorities are in `1–999`; if two deployments hash to the same priority, AWS rejects the apply rather than changing the legacy rules.

## Publication handoff

Read `terraform output -json resolver_runtime` or the `facts/services/resolver-service/runtime` parameter. These are intended values, not publication evidence. Verify the serving task definition and container digest in ECS, `/health` through the public hostname, and an actual CCIP proof and the matching on-chain response. Register `https://resolver-<name>.plyg.zk.money/{sender}/{data}.json` with the same operator, check the entry against the deployed contracts, and record the observed evidence before composing an app release. The permanent resolver publisher's Lambda checks do not verify an ECS task.

In the Sepolia rehearsal, check that one viewer's GET and POST requests share a limit, a second viewer has a separate limit, and a request that bypasses the distribution does not reach the resolver.

To check the Terraform plans offline, initialize both roots with `terraform init -backend=false -lockfile=readonly`, then run `terraform test -test-directory=offline-tests` in each root with Terraform 1.11 or newer. The normal deploy roots still support 1.10.5.
