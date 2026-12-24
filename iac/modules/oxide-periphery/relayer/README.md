# Relayer unit

One [aztec-relay](https://github.com/aztec-labs-eng/aztec-relay/blob/main/SPEC.md) relayer per relayer ID, named `zkmoney-relayer-<target>-<relayer_id>`, with an optional prover node that earns latency tips. The relayer is `@aztec-relay/relayer` of the pinned `vendor/aztec-relay`, and [its README](https://github.com/aztec-labs-eng/aztec-relay/blob/main/yarn-project/relayer/README.md) defines every setting below.

## What a unit holds

| Resource | Purpose |
| --- | --- |
| Relayer host and state volume | The host runs the relayer image as `aztec-relayer.service`. The volume holds the relayer's state file: the requests it ran and has yet to claim, and the tips it proves for. So it has `prevent_destroy`. |
| Prover host and data volume | Only with a `prover` in the release. The host runs `docker.io/azteclabs/aztec` 6.0.0 as `aztec-prover-broker.service` and `aztec-prover-node.service`. The node's proving agents run inside it. The volume holds the chain data, the broker's jobs, the CRS and the proving scratch space. |
| Release parameter | `<ssm_prefix>/relayer/<relayer_id>/release`. Each service reads it when it starts. It holds no secret. |
| Secret containers | `l1-private-key`, `prover-publisher-key` and `prover-node-api-key` of [`env.json`](env.json), under the unit's KMS key. The hosts also read the target's shared `l1-rpc-url` and `prover-l1-rpc-url`. |
| Log groups | `/zkmoney/relayer/<target>/<relayer_id>` and, for the prover node and its broker, `.../prover`. |
| Alarms | See [Alarms](#alarms). |

Both hosts sit in a private subnet with no public address. The relayer host reaches the internet on TCP 443 only, so its L1 RPC, the enclave and an Aztec node that its release names must answer there. Only the unit's relayer reaches the prover node's RPC (8080) and admin (8880) ports. The prover node dials its peers and accepts no inbound peer.

## Settings

[`templates/host.mjs`](templates/host.mjs) writes each container's environment when its service starts.

| Relayer setting | Value |
| --- | --- |
| `L1_RPC_URL` | The shared secret `l1-rpc-url`. The relayer needs `eth_simulateV1`, `eth_getLogs` over 7,200 blocks and `eth_feeHistory` 7 × 1,024 blocks back from it, and refuses a Flashbots Protect URL. |
| `RELAYER_PRIVATE_KEY` | The unit secret `l1-private-key`. The release workflow creates and funds it. |
| `AZTEC_NODE_URL` | The URL in the release's `aztec_node_url_parameter`, else the unit's prover node. The relayer sends no API key, so the node must need none. |
| `RELAY_LEDGER`, `RELAY_VAULT`, `OXIDE_WITHDRAWER`, `OXIDE_ENCLAVE_URL` | `relayLedger`, `relayVault`, `oxideWithdrawer` and `enclaveUrl` of one deployment of the app manifest. A relayer serves the Oxide withdrawals of that deployment only. |
| `RELAYER_STATE_PATH` | `/data/relayer-<vault>.json`, on the state volume. |
| `PROVER_NODE_ADMIN_URL`, `PROVER_NODE_API_KEY` | With a prover node: its admin port and the unit secret `prover-node-api-key`. |
| `PROVING_COST_PER_CHECKPOINT` | `0`. The wallet's fee cut carries the price of a faster withdrawal, so a tip only has to pay for the proof's gas. |
| `PROVING_SECONDS` | The release's `proving_seconds`. See [Proving time](#proving-time). |
| `FLASHBOTS_BLOCK_RANGE`, `MIN_RELAY_PROFIT`, `OFAC_SCREENING`, `OFAC_LIST_URL`, `PREDICATE_*`, `WEB3_SIGNER_URL` | Unset, so the relayer's defaults apply. OFAC screening is on. |

| Prover node setting | Value |
| --- | --- |
| `PROVER_ID` | The relayer's L1 address, which the release workflow writes to `<ssm_prefix>/deploy/<relayer_id>/RELAYER_L1_ADDRESS`. The vault pays a latency tip to the checkpoint's first prover. |
| `PROVER_NODE_PROOF_SUBMISSION_TARGET_ADDRESS` | The vault's `TIMESTAMPER()`, which the release workflow reads from L1. |
| `PROVER_NODE_DISABLE_FULL_EPOCH_PROVING` | `true`: the node proves only what the relayer asks for. |
| `PROVER_PUBLISHER_PRIVATE_KEYS` | The unit secret `prover-publisher-key`, a second funded key. It pays the gas of each proof, and the tips go to the relayer's key. |
| `PROVER_AGENT_COUNT` | The release's `agents`. |
| `NETWORK`, `L1_CHAIN_ID`, `REGISTRY_CONTRACT_ADDRESS` | `network`, `l1ChainId` and `oxidePeriphery.chain.registryAddress` of `targets/<target>.json`. |
| `ROLLUP_VERSION` | The deployment's `rollupVersion` in the app manifest. |
| `ETHEREUM_HOSTS` | The shared secret `prover-l1-rpc-url`. The image writes this URL to its log group when an L1 request fails, so give it a key that no other service uses and that can be revoked alone. |
| `AZTEC_ADMIN_API_KEY_HASH` | The SHA-256 of the unit secret `prover-node-api-key`. |

The prover host's instance type, data volume and agent count have no default. An operator sizes them for the network and gives them to the release workflow.

### Proving time

`PROVING_SECONDS` is how long a proof takes to land on L1. The relayer skips a tip with less than that to its deadline, and starts at most one proof in that time. The default is 600: the oxide-relayer gave a partial epoch proof 10 minutes to finish (`PROOF_COMPLETION__TIMEOUT_MS`). The wallet offers a tip only while its deadline is further away: on mainnet and testnet, where an epoch is 32 slots of 72 seconds, a burn in the last slot the wallet tips, the 25th, lands at least 744 seconds before its deadline under the wallet's fallback calibration. A value above the real proving time skips tips that users paid for. A value below it starts proofs that land late and earn nothing. Measure the proving time on the prover host and set `proving_seconds` in the release to it.

## Release

`.github/workflows/oxide-periphery-relayer.yml` runs [`release/deploy.sh`](release/deploy.sh) for `dev`, `devnext` or `staging`. prod runs no relayer.

1. It reads the deployment's entry in the app manifest, and the vault's `TIMESTAMPER()` from L1.
2. [`release/build_image.sh`](release/build_image.sh) builds the image with aztec-relay's own `release-image/Dockerfile` and pushes it to `zkmoney-aztec-relayer-<target>` as `git-<commit>`, unless that tag exists. aztec-relay publishes no image at the pinned commit. Its packages are built against `vendor/oxide`, so the script requires both Oxide pins to be equal.
3. It plans the root with `-target` on the relayer's module and record, and refuses a plan that changes anything else.
4. It creates the keys that are missing, tops each key up from the operations funder by the target's `relayerFunding`, and writes the relayer's address for the prover node.
5. It starts the prover node's services and then the relayer over SSM, and requires each container to stay up for 30 seconds.

A new host has its services disabled until this workflow starts them. A plan that replaces a host, such as one with a new host AMI or a changed `templates/` file, leaves the services of the new host stopped: run the workflow again. A release without a `prover` destroys the unit's prover host and its data.

A relayer that starts skips every request whose block is already proven, because an Aztec node drops the payload of a finalized transaction. The wallet asks again: for a late sweep or release after an hour, and for the others at the latest when the request expires.

A prover node syncs for a long time on its first start. Until its RPC answers, `...-prover-process-unhealthy` is in alarm, and so is `...-poll-failing` when the relayer scans the prover node.

`bash release/build_image.sh load aztec-relayer:local` builds the image into the local Docker.

## Alarms

Every alarm notifies the tier's alert topic. The L1 observer watches the ClaimFPC's relay balance and every relay request ([`../l1-observer/alarms.tf`](../l1-observer/alarms.tf)). No alarm reads the ETH of the relayer's key or of the prover publisher key: the release workflow tops both up when it runs.

| Alarm | Fires when |
| --- | --- |
| `<unit>-instance-status`, `<unit>-prover-instance-status` | An EC2 status check of the host fails. |
| `<unit>-process-unhealthy`, `<unit>-prover-process-unhealthy` | A service of the host is not running, its volume is not mounted, the prover node's RPC does not answer, or the host's probe reports nothing for 3 minutes. |
| `<unit>-disk-low`, `<unit>-prover-disk-low` | The state volume has less than `disk_free_alarm_gb` free, or the prover's data volume less than a tenth. |
| `<unit>-poll-failing` | The relayer logged an error in each of three 5-minute periods. Its poll logs one whenever it cannot read its Aztec node or its L1 RPC. A failed start of a proof is only a warning, which no alarm reads. |

The relayer has no health endpoint and publishes no metrics. Each host's probe writes `Healthy` and `DiskFreeBytes` to the CloudWatch namespace `AztecRelay/Relayer` every minute.

## Draining oxide-relayers

The oxide-relayers that this root ran keep serving the wallets built before aztec-relay until their operations drain. [`../drained-relayer.tf`](../drained-relayer.tf) takes them out of the root's state without destroying them, and the root's `removed` block does the same for their release records.

### The first apply of each target

An operator applies the root once per target, with no release input, as [the root's README](../../../oxide-periphery/README.md#apply) describes. Until then every release stage that plans the whole root fails its scope check. For a target with an oxide-relayer `<id>`, the plan must show exactly:

- **Forgotten, not destroyed**: every `module.oxide_periphery.module.relayer["<id>"]` address except its cursor alarm, and `aws_ssm_parameter.relayer_release["<id>"]`. Terraform reports each as "will no longer be managed by Terraform, but will not be destroyed".
- **Destroyed**: `module.oxide_periphery.module.relayer["<id>"].aws_cloudwatch_metric_alarm.cursor_age` and the collector's `aws_vpc_security_group_ingress_rule.otlp_from_producer["relayer-<id>"]`.
- **Replaced**: the collector's task definition, whose configuration loses the oxide-relayer's metrics. Its service changes in place to run the new one.
- **Created**: the `zkmoney-aztec-relayer-<target>` repository and lifecycle policy of `module.oxide_periphery.module.image["aztec-relayer"]`, and its fact, `aws_ssm_parameter.image_fact["aztec-relayer"]`, and the secret container `module.oxide_periphery.aws_secretsmanager_secret.shared["PROVER_L1_RPC_URL"]`.

Stop if the plan destroys anything else.

A draining relayer keeps its host, state volume, IAM role, security group, log group, secrets, KMS key, release parameter and the `zkmoney-oxide-relayer-<target>` repository it pulls its image from. Its `-instance-status`, `-process-unhealthy` and `-disk-low` alarms keep working, because EC2 and its own probe feed them. The collector takes no metric from it, so it has no `oxide.relayer.*` metrics and no cursor alarm. Its exports to the collector fail, which does not stop it. No workflow of `main` deploys it. To change its image, push the fixed image to `zkmoney-oxide-relayer-<target>`, set `image_uri` in its release parameter and restart `oxide-relayer.service` on the host.

A new relayer cannot take the ID of a draining one: the two would share every AWS name. The root refuses such a release while the record `<factsPath>/release/relayer/<id>` exists.

### Terminate a drained relayer

Do this by hand, per relayer, once the operations of the old wallets have drained. `<unit>` is `zkmoney-relayer-<target>-<id>`.

1. Delete the alarms `<unit>-instance-status`, `<unit>-process-unhealthy` and `<unit>-disk-low`. The last two treat missing data as a breach.
2. On the host, over SSM: `systemctl disable --now oxide-relayer.service`.
3. Send the ETH and the payout tokens left on its L1 key, the secret `<unit>/l1-private-key`, to the operations funder.
4. Terminate the instance `<unit>-host`, then delete the volume `<unit>-state`.
5. Delete the instance profile `<unit>-host` and its role, with the role's inline policy `<unit>-runtime` and its `AmazonSSMManagedInstanceCore` attachment.
6. Delete the security group `<unit>-host`, the log group `/zkmoney/relayer/<target>/<id>`, the secret `<unit>/l1-private-key`, the alias `alias/<unit>-secrets` with its KMS key, and the parameter `<ssm_prefix>/relayer/<id>/release`.
7. Delete the record `<factsPath>/release/relayer/<id>` last. It frees the relayer ID. Secrets Manager keeps a deleted secret's name through its recovery window, so do not reuse the ID for 30 days.

Once no target has a draining relayer, delete `../drained-relayer.tf`, the root's `removed` block in `releases.tf`, the `draining_relayer_ids` guard and the `oxide-relayer` repository in `../images.tf`.
