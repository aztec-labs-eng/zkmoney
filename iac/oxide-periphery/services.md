# Oxide periphery services

The [`oxide-periphery`](README.md) root also holds the target's resolver gateway, relayers, L1 observer and OTel collector, in the same state. [`services.tf`](services.tf) calls [`modules/oxide-periphery`](../modules/oxide-periphery/README.md) once, and [`releases.tf`](releases.tf) holds each service's release.

Each target's [`targets/<target>.json`](../../targets/README.md) names its tier, its Oxide environment and its tier's SSM root, `ssmPrefix`. The services' facts live under `<ssmPrefix>/facts/oxide-periphery/<target>` and their settings under `<ssmPrefix>/oxide-periphery/<target>`. The deployer and the workflows read the same file. Every AWS name follows the target, so `dev` and `devnext` stay apart in one account. The Oxide environment stays on the metrics: every service sends it as `deployment.environment.name`, so oxide's alarm and dashboard queries keep working.

## What the services create

| Resource | Name | Notes |
| --- | --- | --- |
| Resolver | `zkmoney-resolver-<target>-<operator_id>` | The CCIP-read gateway at `https://<operator_id>.<tier zone>`, or `https://<operator_id>.<target>.<tier zone>` for `devnext` |
| Relayers | `zkmoney-relayer-<target>-<relayer_id>` | One aztec-relay relayer host per relayer ID, and its prover node host when its release has one ([relayer unit](../modules/oxide-periphery/relayer/README.md)). prod runs no relayer |
| L1 observer | `zkmoney-l1-observer-<target>` | The Lambda, its schedule, alarms and dashboard |
| OTel collector | `oxide-otel-collector-zkmoney-<target>` | Receives the services' metrics and writes them to the CloudWatch `Oxide` namespace |
| ECR repositories | `zkmoney-aztec-relayer-<target>`, `zkmoney-resolver-service-<target>`, `zkmoney-l1-observer-<target>` | One per service image, published at `/obsidion/<tier>/facts/oxide-periphery/<target>/images/<image>/repository-url`. `zkmoney-oxide-relayer-<target>` stays for the draining oxide-relayers |
| Secrets Manager | `zkmoney/<target>/shared/{l1-rpc-url,l1-metrics-rpc-url,prover-l1-rpc-url,aztec-node-api-key}` | The services' shared secrets. An operator writes them ([below](#write-the-shared-secrets)) |
| SSM parameters | `/obsidion/<tier>/facts/oxide-periphery/<target>/release/*` | Each service's release record ([Releases](#releases)) |

The services run in the tier's app VPC. The resolver's CloudFront certificate and WAF are in `us-east-1`; everything else is in `eu-west-2`.

The observer reads the Aztec node URLs from `/obsidion/<tier>/oxide-periphery/<target>/deploy/AZTEC_NODE_URL` and `deploy/l2/<rollup>/L2_AZTEC_NODE_URL`, which the deployer writes. It reads them without decryption, so these two must be String parameters. A relayer scans its own prover node, or the node whose URL is in the String parameter that its release names. It sends no API key, so that node must need none.

## What differs per target

Every difference is in [`services.tf`](services.tf).

| Setting | dev | devnext | staging | prod |
| --- | --- | --- | --- | --- |
| Resolver gateway host | `<op>.dev.zk.money` | `<op>.devnext.dev.zk.money` | `<op>.staging.zk.money` | `<op>.zk.money` |
| Gateway reserved and provisioned concurrency | 60, 0 | 60, 0 | 60, 0 | 100, 14 |
| Gateway API rate and burst | 5/s, 10 | 5/s, 10 | 5/s, 10 | 5/s, 50 |
| Observer token alarms | TST, sUSDS | all tokens | all tokens | all tokens |
| Metrics forwarded to the global Aztec collector | yes | no | yes | yes |
| Permissions boundary on the services' IAM roles | none | none | none | the prod deploy role's |

The gateway's origin is `origin-<op>` on the same domain. The gateway values are the `resolverGateway` field of Oxide's profiles. The observer value is `l1ObserverTokenSymbols` in each target's `oxidePeriphery`, and the forwarding is its `globalMetricsEnabled`. A relayer's prover node joins the target's `network` with its `l1ChainId` and the `registryAddress` of its `oxidePeriphery.chain`. In prod, the deploy role can only create roles that carry its own boundary ([`iac/accounts/prod`](../accounts/prod/README.md)), so the root gives each prod role that boundary. The alarms notify the tier's alert topic (`/obsidion/<tier>/facts/observability/alert-topic-arn`).

At a switch-over, check the gateway host against the gateway URL that the target's app manifest and the on-chain resolver entry carry before you stop oxide's gateway.

## Write the shared secrets

The services read the L1 RPC URL, the L1 metrics RPC URL, the prover nodes' L1 RPC URL and the Aztec node API key from Secrets Manager. A target whose relayers have no prover node needs no value for the prover's. Terraform creates the containers and never sees the values. Write them once per target, after the first apply:

```sh
aws secretsmanager put-secret-value --region eu-west-2 --secret-id zkmoney/$TARGET/shared/l1-rpc-url --secret-string "$L1_RPC_URL"
aws secretsmanager put-secret-value --region eu-west-2 --secret-id zkmoney/$TARGET/shared/l1-metrics-rpc-url --secret-string "$L1_METRICS_RPC_URL"
aws secretsmanager put-secret-value --region eu-west-2 --secret-id zkmoney/$TARGET/shared/prover-l1-rpc-url --secret-string "$PROVER_L1_RPC_URL"
aws secretsmanager put-secret-value --region eu-west-2 --secret-id zkmoney/$TARGET/shared/aztec-node-api-key --secret-string "$AZTEC_NODE_API_KEY"
```

Each resolver and relayer also has secret containers of its own, listed in its `env.json`. The deployer's provision stages write the resolver's, by the ARNs in `terraform output -json resolver`. A relayer's release creates and funds its keys.

## Releases

Each service has its own release input: `resolver` (the operator ID and, once its image and contracts exist, the gateway), `relayers` (keyed by relayer ID) and `l1_observer`. A run sets only the service it releases. After every apply, the root records each release as JSON at `/obsidion/<tier>/facts/oxide-periphery/<target>/release/{resolver,l1-observer,aztec-relayer/<id>}`. The next run reads those records and uses them for every service it does not set. A record at `release/relayer/<id>` is a draining oxide-relayer's: the root no longer manages it, and it keeps a new relayer from taking that ID.

So a run that sets one service plans changes to that service and its record only. A run that sets nothing changes no service: the recorded JSON equals what was applied, so the plan is empty. Releasing the same inputs again also plans no change.

A record is written only after the services apply, so a failed run leaves the previous one. `prevent_destroy` on the records, the gateway and observer functions and each relayer's state volume stops any plan that would remove a service whose record went missing. Removing a service is a reviewed code change.

### Release one service

Put the release in a var file, plan it, and check that the plan changes nothing outside that service before you apply it:

```sh
cat > /tmp/release.tfvars.json <<'JSON'
{ "l1_observer": { "image_digest": "sha256:<64 hex>", "manifest_url": "<app manifest URL of the Oxide environment>" } }
JSON
terraform plan -var "environment=$TARGET" -var-file=/tmp/release.tfvars.json -out=/tmp/release.tfplan
terraform show -json /tmp/release.tfplan \
  | jq -r '.resource_changes[] | select(.change.actions != ["no-op"] and .change.actions != ["read"]) | .address'
terraform apply /tmp/release.tfplan
```

Every changed address must start with the service's module, here `module.oxide_periphery.module.observer`, or be its record, `aws_ssm_parameter.release["l1-observer"]`. A relayer release is `{ "relayers": { "<relayer_id>": { "image_digest", "relay_ledger", "relay_vault", "oxide_withdrawer", "enclave_url", "aztec_node_url_parameter", "prover" } } }`, under `module.oxide_periphery.module.aztec_relayer["<relayer_id>"]`. Its record is `aws_ssm_parameter.aztec_relayer_release["<relayer_id>"]`, which waits only for the relayers. The relayer release plans with `-target` on its module and its record, and the gateway release on its module, its record and its collector rule, so drift in the other services doesn't block them. The other stages plan the whole root. A gateway release is `{ "resolver": { "operator_id", "gateway": { "image_digest", "name_registry_address", "resolver_address", "deposit_token_addresses" } } }`, under `module.oxide_periphery.module.resolver[0]`. Its record is `aws_ssm_parameter.release["resolver"]`. That resource also holds the observer's record, so it waits only for the resolver and the observer's function, not for the observer's alarms and dashboard. A relayer's hosts boot with their services disabled. Its release workflow starts them once it has created and funded the keys ([relayer unit](../modules/oxide-periphery/relayer/README.md#release)).

Push each image to its repository under a tag, then release it by digest. Runs for one target must not overlap: give every workflow that applies this root one concurrency group for the target.

### Bring up the resolver

The resolver comes up in four runs. Each run's output is `terraform output -json resolver`, which has the keys of oxide's resolver foundation and runtime outputs.

1. `{ "resolver": { "operator_id": "<operator_id>" } }` with `-var resolver_bootstrap=true`: the database, Valkey, proxy, API, CloudFront and the bootstrap host. Then write the resolver's own secrets from its `env.json`.
2. Run the database bootstrap on the bootstrap host through SSM. It creates the `resolver_app` role and schema from `db_master_secret_arn` and `secret_arns["db-app"]`.
3. A run without `resolver_bootstrap`: it removes the bootstrap host. Then write the `db-url` secret through the proxy endpoint.
4. The gateway release above. The operator stage then writes the gateway's `public_url` on chain.

`resolver_bootstrap` is not recorded. Run steps 1 to 3 in one workflow, so that no other run removes the host in between.

### Switch the observer on

A target's first observer release is its switch-over: the release creates the Lambda with its 5-minute schedule on. Before you run it, disable oxide's schedule (`oxide-l1-observer-<oxide environment>-schedule`) and wait for its last run to finish, at most the Lambda's 2-minute timeout. Then copy oxide's cursor (`/oxide/<oxide environment>/runtime/l1-observer/state`) to `/obsidion/<tier>/oxide-periphery/<target>/runtime/l1-observer/state`. Run the release right after: the observer resumes from the copied cursor and catches up on the blocks it missed. A release without the copy starts from an empty cursor and loses oxide's counts and its withdrawal tracking. The relay check has nothing to copy: it keeps its state at `l1-observer/relay.json` in `zkmoney-l1-observer-state-<target>-<account>`, and its first run starts at the proven L2 tip and the finalized L1 block.

## Check the root offline

`tests/` plans the root against mocked providers with `terraform test`: the release records, and that the names the services read from `targets/<target>.json` match the backend's own names in [`environment.tf`](environment.tf) and [`ssm-facts.tf`](ssm-facts.tf). `.github/scripts/tf-check.sh` runs it.

## Rehearse in dev

This rehearsal has not run yet. It needs the dev account's credentials. Record each plan's changed addresses as evidence.

1. Apply without releases. In a target that ran an oxide-relayer, this apply takes it out of the state ([the first apply of each target](../modules/oxide-periphery/relayer/README.md#the-first-apply-of-each-target)). A second plan must show no changes. Write the shared secrets.
2. Bring up the resolver and release its gateway, as above. Each plan may change only the resolver and its record.
3. Release the observer with an image digest. The plan may change only `module.observer` and `release["l1-observer"]`.
4. Release a relayer. The plan may change only `module.aztec_relayer["<relayer_id>"]` and its record.
5. Release the observer again with a new digest, then the relayer again. Each plan must leave the resolver and the other service unchanged.
6. Plan without releases. It must show no changes.
