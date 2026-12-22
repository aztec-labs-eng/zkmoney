# Resolver gateway deployment

Run one gateway deployment at a time. The deployment script does not serialize concurrent runs.

## Versioned routing

The resolver gateway runs as a Lambda function. Each deployment publishes an immutable version and moves the `live` alias to that version. API Gateway always targets the alias.

Terraform owns the API integration and deployment configuration. The deployment script owns the Lambda function, published versions, alias, and invoke permissions.

The script reuses a published version when its managed configuration matches the latest function configuration. An alias revision check protects cutover against concurrent changes. After cutover, the script checks the gateway health endpoint. If that check fails, the script restores the previous alias version when one exists.

## Deployment

1. Apply Terraform to provision the API with the known `live` alias address.
2. Run the gateway stage to create or update the function code and configuration.
3. The stage publishes a version, creates or updates `live`, grants invocation permission, and checks health.

Terraform does not require the function or alias to exist. Requests fail until initial deployment creates both and grants permission. Migrating an existing unqualified integration can also interrupt requests between the Terraform apply and staging.

Traffic moves when the alias changes. Health readiness covers application startup, without prover initialization or a synthetic proof.

Smoke-failure rollback uses the revision returned by cutover, so it cannot overwrite a later operator change. Cutover atomically records the previous and candidate versions in the alias description. Health success or successful rollback clears that record. An interrupted run can leave the candidate serving traffic. A rerun refuses changes while that record remains.

For recovery, inspect `aws lambda get-alias --function-name <function> --name live`. After checking health and pool readiness, restore the recorded previous version:

```sh
aws lambda update-alias --function-name <function> --name live --function-version <previous> --description '' --revision-id <inspected-revision>
```

Alternatively, accept the current candidate after checking health with the same command without `--function-version <previous>`. Both commands reject intervening alias changes.

## Operator key

The operator's key is an MLKEM1024-P384 key pair ([resolver-shared-secret.md](resolver-shared-secret.md)). Its private key is a 32-byte seed, as 0x-hex, in the operator's `circuit-key` Secrets Manager secret. The operator's entry on L1 publishes the 1,665-byte public key that the seed expands to, and the wallet seals each account's resolver shared secret to that key.

Every command that handles the key needs Node 24.22 or later, which has native MLKEM1024-P384. The commands below run in `packages/tooling/l1-deployer` after `pnpm build:l1-deployer`.

### Generate the key

The resolver bring-up generates the key. `bootstrap_resolver_foundation` runs `seed_aws_params`, which writes a new private key to `circuit-key` when the secret is empty and prints the SHA-256 of its public key. It keeps a key that is already there, and refuses `--rotate` for it. The operator job of `deploy-oxide-periphery.yml` then publishes the key: `set_operator_entry` derives the public key from `RESOLVER_PRIVATE_KEY` and writes it with the entry.

To generate a key outside AWS, for a local gateway or to supply one yourself, run:

```sh
node dist/cli.js new_operator_key
```

It prints the private key, the public key and the SHA-256 of the public key. The sandbox registers a fixed key, which `OXIDE_RESOLVER_PRIVATE_KEY` overrides.

## Capacity

The environment profile sets the gateway capacity in its `resolverGateway` field. Every environment that runs a resolver operator sets the field. `reservedConcurrency` has no default, so the profile must set it. Another field that the profile does not set keeps the default of the resolver Terraform roots. Production environments must set all fields.

- `reservedConcurrency` is the maximum number of resolves that run at the same time. It is also the spend cap. A request above it gets a Lambda throttle error, which the client sees as an HTTP 503.
- `provisionedConcurrency` is the number of initialized executions that the `live` alias keeps. These executions do not have a cold start. Calculate it as the API rate multiplied by the warm resolve time, plus 2.
- `apiRateLimit` and `apiBurstLimit` are the API stage throttle. A request above the throttle gets an HTTP 429 at the API, before it starts an execution.

The API must not admit more resolves than the gateway can run. The deployer refuses a profile where the API rate multiplied by the worst-case resolve time (10 seconds), plus the burst, is more than the reserved concurrency. Then the throttle, not the Lambda, rejects excess load.

The foundation stage applies the throttle. The runtime stage applies the concurrency. When the alias moves to a new version, Lambda allocates the provisioned executions again, and requests can get cold starts during the allocation.

## Native prover selection

The resolver proof library requires the native bb backend. The resolver image selects the binary from its matching bb.js dependency and checks that it is executable. Both resolver image build paths target linux/amd64.

A native initialization failure rejects the proof request instead of selecting WASM. This layer does not initialize the prover during gateway startup. Enclave hashing keeps its separate WASM configuration.
