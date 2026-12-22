# Resolver gateway

The resolver gateway answers the EIP-3668 (CCIP-Read) lookups of the Resolver module. For each lookup it opens the resolver shared secret that the name's account sealed to the gateway's operator, proves the salt of the account's next nonce, and returns the proof with the SIPA that the salt predicts. [resolver-shared-secret.md](resolver-shared-secret.md) defines the shared secret, its handover and the salts. The code is `packages/backend/resolver-service`, whose README lists every setting.

## Resolving a name

A lookup is `GET /{sender}/{data}.json` or a `POST` of `{sender, data}`, where `data` is `resolve(name, addr(node))` calldata. The gateway:

1. Takes a token from the rate limit of the client's address and the name: `OXIDE_RESOLVER_RATE_REQUESTS_PER_HOUR` lookups an hour, 100 by default.
2. Checks that `sender` is the Resolver module it answers for, `OXIDE_RESOLVER_ADDRESS`.
3. Reads the name's account through the `NameRegistry`, and the account's record from the current `AccountMetadataRegistry`. The record must name this operator, `OXIDE_RESOLVER_OPERATOR_ADDRESS`.
4. Checks that the name can take a deposit: the forwarding table of the module's deposit SIPA factory serves the record's rollup version, and a deposit token has a row whose portal is open on the canonical rollup.
5. Opens the account's shared secret and checks it against the record's shared secret commitment.
6. Takes the account's next nonce of the UTC day of the latest L1 block. Nonces start at 0.
7. Derives the salt from the shared secret, proves it with the resolver circuit, and predicts the deposit SIPA of the salt.
8. Returns `(proof, publicInputs, sipa)`. The module's `resolveWithProof` verifies the proof against the record and predicts the same SIPA before it returns it.

A name refused in steps 1 to 5 spends no nonce. A lookup that fails after step 6 leaves its nonce unused, and so does a lookup that nobody pays, so a wallet scans past unused nonces.

## The handover

The gateway stores no shared secret. It opens the account's latest `ResolverSharedSecretSealed` that names this operator with the `info` of the chain, the registry, the account and the operator. It refuses the name when the account has no such event, when its key does not open the handover, or when the opened shared secret's commitment differs from the record's.

The gateway holds the operator's key as a native, non-extractable WebCrypto key. It imports it before it opens anything else, and it refuses to boot on a runtime without native MLKEM1024-P384, which needs Node 24.22 or later. It reads the chain id once when it starts, so a lookup never asks L1 for it.

### Handover index

A handover is public: only the operator's key opens it. The indexer keeps, in the gateway's SQL store, the latest handover of each account to this operator, with its block and log index, and a cursor: the last block the index covers. It is the same image with `OXIDE_RESOLVER_MODE=indexer`, which an EventBridge rule runs every 5 minutes. Each run reads `ResolverSharedSecretSealed` of this operator from the block after the cursor up to 12 blocks below the head, writes the latest handover of each account, and then moves the cursor. The registry does not check a handover, so the indexer skips an event whose bytes are not 1,714 long, a handover's length. A run starts no new 10,000-block query after 90 seconds, and the next run goes on from the cursor. The first run starts one week of blocks (50,400) below that depth, so an account whose latest handover is older than that when the indexer first runs is not indexed. The indexer has a reserved concurrency of 1, so two runs never write at once, and an alarm fires on its errors. A `local` gateway runs the indexer in its own process every 5 seconds.

A lookup takes the account's handover from the index, with no L1 read. When the index has none, or the indexed one does not open to the record's shared secret commitment, the lookup reads only the blocks the index has not reached: one `eth_getLogs` from the block after the cursor to the head, filtered by the account and the operator. Before the indexer's first run there is no cursor, and the lookup is refused with no L1 read. Each miss logs one line with its reason (`not_indexed`, `indexed_mismatch` or `no_cursor`), the account, the operator and the block range. The line is a warning when the range is longer than 10,000 blocks, which means the indexer is behind.

## Operator key

The operator's key is an MLKEM1024-P384 key pair ([resolver-shared-secret.md](resolver-shared-secret.md)). Its private key is a 32-byte seed, as 0x-hex, in the operator's `circuit-key` Secrets Manager secret. The operator's entry on L1 publishes the 1,665-byte public key that the seed expands to, and the wallet seals each account's resolver shared secret to that key.

| Setting | Value |
| --- | --- |
| `OXIDE_RESOLVER_PRIVATE_KEY` | The operator's private key. Required. |
| `OXIDE_RESOLVER_OPERATOR_ADDRESS` | The address that keys the operator's entry in the `AccountMetadataRegistry`, which records and handovers name. Required. |

On AWS, `OXIDE_RESOLVER_PRIVATE_KEY_SECRET_ID` names the `circuit-key` secret. The release sets `OXIDE_RESOLVER_OPERATOR_ADDRESS` from its `operator_address`.

Every command that handles the key needs Node 24.22 or later, which has native MLKEM1024-P384. The commands below run in `packages/tooling/l1-deployer` after `pnpm build:l1-deployer`.

### Generate the key

The resolver bring-up generates the key. `bootstrap_resolver_foundation` runs `seed_aws_params`, which writes a new private key to `circuit-key` when the secret is empty and prints the SHA-256 of its public key. It keeps a key that is already there, and refuses `--rotate` for it. The operator job of `deploy-oxide-periphery.yml` then publishes the key: `set_operator_entry` derives the public key from `RESOLVER_PRIVATE_KEY` and writes it with the entry.

Do not rotate `circuit-key` while any account is sealed to the operator. No wallet re-seals a shared secret to a new key yet, so the gateway could no longer open those accounts' handovers ([resolver-shared-secret.md](resolver-shared-secret.md)).

To generate a key outside AWS, for a local gateway or to supply one yourself, run:

```sh
node dist/cli.js new_operator_key
```

It prints the private key, the public key and the SHA-256 of the public key. The sandbox registers a fixed key, which `OXIDE_RESOLVER_PRIVATE_KEY` overrides.

## Errors

The gateway answers an error with `{ message }`, with any Infura URL redacted. Each answer counts under its outcome in the gateway's metrics.

| Status | Outcome | When |
| --- | --- | --- |
| 400 | `invalid_request` | `data` is not `resolve(bytes,bytes)` calldata that wraps `addr(bytes32)`, or a `POST` body is not JSON `{sender, data}`. |
| 400 | `unexpected_sender` | `sender` is not the module the gateway answers for. The gateway logs it as an error: the deployment and the name's ENS record disagree. |
| 404 | `unknown_name` | The name has no owner, has no record in the current registry, or its record names another operator. A client sends such a name only when the gateway's L1 node lags its own, or when the gateway's settings do not match what the module reads. |
| 409 | `undepositable_portal` | The table serves another rollup version, or no deposit token has an open portal. |
| 429 | `rate_limited` | The client used its lookups of the name for the hour. |
| 503 | `limiter_unavailable` | The rate limiter's store is unreachable. The gateway refuses every lookup until it is back. |
| 500 | `internal_error` | The account has no handover to this operator, no key opens it, or its shared secret does not match the record. |
| 500 | `nonce_exhausted` | The account used every nonce of the day. |
| 500 | `store_error`, `proof_error` | The nonce store or the prover failed. |

## Deployment

Run one gateway deployment at a time. The deployment script does not serialize concurrent runs.

### Versioned routing

The resolver gateway runs as a Lambda function. Each deployment publishes an immutable version and moves the `live` alias to that version. API Gateway always targets the alias.

Terraform owns the API integration and deployment configuration. The deployment script owns the Lambda function, published versions, alias, and invoke permissions.

The script reuses a published version when its managed configuration matches the latest function configuration. An alias revision check protects cutover against concurrent changes. After cutover, the script checks the gateway health endpoint. If that check fails, the script restores the previous alias version when one exists.

### Release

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

### Capacity

The environment profile sets the gateway capacity in its `resolverGateway` field. Every environment that runs a resolver operator sets the field. `reservedConcurrency` has no default, so the profile must set it. Another field that the profile does not set keeps the default of the resolver Terraform roots. Production environments must set all fields.

- `reservedConcurrency` is the maximum number of resolves that run at the same time. It is also the spend cap. A request above it gets a Lambda throttle error, which the client sees as an HTTP 503.
- `provisionedConcurrency` is the number of initialized executions that the `live` alias keeps. These executions do not have a cold start. Calculate it as the API rate multiplied by the warm resolve time, plus 2.
- `apiRateLimit` and `apiBurstLimit` are the API stage throttle. A request above the throttle gets an HTTP 429 at the API, before it starts an execution.

The API must not admit more resolves than the gateway can run. The deployer refuses a profile where the API rate multiplied by the worst-case resolve time (10 seconds), plus the burst, is more than the reserved concurrency. Then the throttle, not the Lambda, rejects excess load.

The foundation stage applies the throttle. The runtime stage applies the concurrency. When the alias moves to a new version, Lambda allocates the provisioned executions again, and requests can get cold starts during the allocation.

### Native prover selection

The resolver proof library requires the native bb backend. The resolver image selects the binary from its matching bb.js dependency and checks that it is executable. Both resolver image build paths target linux/amd64.

A native initialization failure rejects the proof request instead of selecting WASM. This layer does not initialize the prover during gateway startup. Enclave hashing keeps its separate WASM configuration.
