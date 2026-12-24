# modules/oxide-periphery

The Oxide periphery's services for one wallet target: the resolver gateway, the relayers with their prover nodes, the L1 observer and the target's OTel collector. [`iac/oxide-periphery/services.tf`](../../oxide-periphery/services.tf) calls it once per target, and sets every per-target value.

| Module | Creates |
| --- | --- |
| [`resolver`](resolver) | The resolver gateway: Postgres behind an RDS proxy, Valkey, the HTTP API with its origin authorizer, CloudFront with a WAF, the database bootstrap host, and the gateway Lambda once its release is set |
| [`relayer`](relayer/README.md) | One aztec-relay relayer per relayer ID: its host, state volume, release parameter, secret containers and alarms, and an optional prover node host that earns latency tips |
| [`l1-observer`](l1-observer) | The observer's execution role, security group, log group, cursor parameter, state bucket, alarms and dashboard |
| [`observer`](observer) | The observer Lambda and its 5-minute schedule |
| [`otel-collector`](otel-collector) | The target's OTel collector: one Fargate task behind a Cloud Map name that writes the services' metrics to CloudWatch |
| [`secure-bucket`](secure-bucket/README.md) | The observer's state bucket |

Every AWS name starts with `zkmoney-` and follows the wallet target (`target`). The `dev` and `devnext` targets share account 537528034684 with oxide's own v6-dev and devnext stacks, which keep running until cleanup, so oxide's names would collide. Oxide's own variables (`environment`, `deployment_env`, `deployment_env_name`) keep the Oxide environment, and with it the metric namespaces, metric names, dimensions, `service.name`, alarm and dashboard filters. Secret slot names, S3 state keys and oxide's SSM suffixes such as `runtime/l1-observer/state` stay as they are.

The collector is named after `zkmoney-<target>`. It inserts that value as `deployment.environment.name` only into metrics that lack one, so every service sends its own Oxide environment there through `OTEL_RESOURCE_ATTRIBUTES`.

## Where the files come from

Oxide's deletion PR (oxide#1678) deletes `infra/resolver`, `infra/relayer` and `infra/observer`. The resolver and observer roots move here. Oxide keeps `infra/modules/otel-collector`, `infra/modules/l1-observer`, `infra/modules/secure-bucket` and `infra/root/l1_observer.tf` until cleanup (ZKM-2266), so those are copies. Every file in the table started as oxide's at `c6806ecc`. The wiring changes are the inputs, the `zkmoney-` names, and the shared resources that oxide's root provided.

| Here | Oxide at c6806ecc | Kind |
| --- | --- | --- |
| `otel-collector/*` | `infra/modules/otel-collector/*` | Copy. `outputs.tf` is byte-identical. `config.yaml.tftpl` differs in the dimension sets of the L1 observer's metrics, which follow the metrics that this repo's observer publishes, and declares no metric of oxide's relayer. `main.tf`, `variables.tf` and `README.md` have changed here since, and `main.tf` gives the roles an optional permissions boundary |
| `secure-bucket/*` | `infra/modules/secure-bucket/*` | Copy, byte-identical |
| `l1-observer/outputs.tf` | `infra/modules/l1-observer/` | Copy, byte-identical |
| `l1-observer/main.tf`, `alarms.tf`, `dashboard.tf`, `variables.tf` | `infra/modules/l1-observer/` | Copy, wiring: a `target` input, resource, bucket, alarm and dashboard names that start with `zkmoney-` and follow it, and an optional permissions boundary on the execution role. The alarms and the dashboard also follow this repo's observer: they read its relay check in place of oxide's SIPA sweep and refund checks |
| `l1-observer.tf` | `infra/root/l1_observer.tf` | Copy, wiring: the module inputs, and the handles passed to `observer` instead of published to SSM |
| `observer/main.tf`, `versions.tf` | `infra/observer/main.tf`, `versions.tf` | Move, wiring: handles and collector as inputs, no provider, no adoption imports, the function created once a release is set, the schedule switch, and the wallet's Terraform 1.10 floor |
| `resolver/*.tf` | `infra/resolver/foundation/*.tf` | Move. `alarms`, `cache`, `database`, `namespace` and `proxy` are byte-identical. `iam`, `images`, `network`, `outputs`, `secrets`, `variables` and `versions` take the network, repository, shared secrets and collector as inputs. `bootstrap` and `iam` give their roles an optional permissions boundary, and `edge` pins the authorizer zip's file mode |
| `resolver/gateway.tf`, `gateway-edge.tf`, `gateway-alarms.tf` | `infra/resolver/runtime/gateway.tf`, `edge.tf`, `alarms.tf`, and the guardrails of `state.tf` | Move, wiring: one state instead of a remote-state read, created once the gateway release is set |
| `resolver/env.json`, `templates/origin-authorizer.mjs` | `infra/resolver/env.json`, `foundation/templates/` | Move, byte-identical |

`infra/relayer` does not move: [`relayer`](relayer/README.md) runs aztec-relay's relayer and is written here. [`drained-relayer.tf`](drained-relayer.tf) takes the oxide-relayers that `infra/relayer` ran out of the state without destroying them, and they keep running until the old wallets' operations drain ([Draining oxide-relayers](relayer/README.md#draining-oxide-relayers)).

`infra/resolver/foundation/retired_watcher.tf` does not move. It only drops the retired SIPA watcher from oxide's state, and the resolver moves as its gateway only. The roots' `.gitignore`, backend and tfvars examples and `infra/observer/README.md` do not move either; [`services.md`](../../oxide-periphery/services.md) replaces them.

## Glue

These files replace what oxide's root gave the moved roots. Nothing in them is copied.

| File | Replaces in oxide | Why |
| --- | --- | --- |
| `network.tf` | `<ssmRoot>/<env>/shared/network`, oxide's VPC for each environment | The services run in the tier's app VPC, found by its `Name` and `Tier` tags. Its private subnets are both the service and the data subnets |
| `secrets.tf` | The `l1-rpc-url`, `l1-metrics-rpc-url` and `aztec-node-api-key` containers of `infra/root/deployment_secrets.tf`, and their key | The services read these from Secrets Manager by ARN. They are `zkmoney/<target>/shared/*`, and an operator writes the values. `prover-l1-rpc-url` is new here: the relayers' prover nodes read it |
| `images.tf` | The relayer and resolver repositories in oxide's root | Each image needs a repository in the environment's account. `oxide-relayer` stays for the draining oxide-relayers, which pull from it |
| `main.tf` | The module calls in oxide's roots, and `infra/root/otel_collector.tf` | Wires the services to each other and to the collector in one state |
| `variables.tf`, `outputs.tf` | The roots' tfvars and outputs | Takes the per-target values and releases from the root, and gives each service's outputs in the shape oxide's roots gave them |
