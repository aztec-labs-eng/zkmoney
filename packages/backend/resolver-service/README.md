# @oxide/resolver-service

The SIPA resolver resolves an ENS name to a counterfactual **SIPA** (Segregated Incoming Payment Address). It is an EIP-3668 CCIP HTTP gateway (`node dist/main.js`). Per request it reads the name's account and the account's user record through the NameRegistry, opens the resolver shared secret that the account sealed to this operator, allocates the next `(user, day)` nonce, derives the salt, `recipientCommitment` and `recoveryCommitment`, generates the resolver-circuit honk proof, and returns the `(proof, publicInputs)` blob that the SIPAResolver's `resolveWithProof` consumes to yield the SIPA. [Resolver shared secret](../../../internal-docs/oxide-periphery/resolver-shared-secret.md) defines the shared secret, its handover and the salt.

The account's shared secret reaches the gateway in the account's latest `ResolverSharedSecretSealed` event for this operator, sealed with HPKE MLKEM1024-P384. The gateway takes the event from the [handover index](#handover-index) in its store, opens it with the operator's key and refuses the request when the shared secret's commitment differs from the record's. It stores no shared secret. It opens handovers with the runtime's native MLKEM1024-P384, so it needs Node 24.22 or later and refuses to boot without it. It reads the L1 chain id once at boot, and a resolve never asks the chain for it.

The resolver does not watch, broadcast or announce SIPAs. The recipient wallet derives the same salt from its shared secret, checks the SIPA of each nonce of a day for funds, and broadcasts the sweeps. Nonces of a `(user, day)` start at 0. A nonce can have no funded SIPA: an unpaid resolve or a failed request still uses it. Wallets must scan past empty nonces.

| `OXIDE_RESOLVER_MODE` | store | rate limiter |
| --------------------- | ------------------------------------------------- | ----------------------------------------------- |
| `local` (default)     | LMDB at `_DATA_DIR` (Postgres when `_DB_URL` set) | Redis at `_REDIS_URL`, or `memory:` in-process  |
| `gateway`             | Postgres at `_DB_URL`                             | Redis at `_REDIS_URL`                           |
| `indexer`             | Postgres at `_DB_URL`                             | none                                            |

`local` runs one process, for dev and e2e, and runs the handover indexer in that process every 5 seconds. `gateway` is one instance of the Lambda fleet: the instances share one SQL store, so the gateway capacity is the instance count. `indexer` is the scheduled Lambda that keeps the handover index of that store. The store holds the nonce counters and the handover index. Each gateway process drops the counters of past days once a day.

The per-`(IP, name)` rate limiter is enforced strictly: while its store is unreachable every resolve is refused (503) rather than admitted unchecked.

The gateway refuses a name with 409 (outcome `undepositable_portal`) when the forwarding table of the deposit SIPA factory serves a rollup version other than the user record's, or when no deposit token has a table row whose portal is open on the canonical rollup. This stops payers from funding a SIPA on an old rollup.

The gateway answers 400 (outcome `invalid_request`) to a request whose `{data}` is not `resolve(bytes,bytes)` calldata that wraps `addr(bytes32)`, or whose POST body is not JSON `{sender, data}`. It does not log this answer at error level, so a scanner does not look like a gateway fault.

The gateway answers 404 (outcome `unknown_name`), with no error log, to a name with no owner in the NameRegistry, with no record in the current metadata registry, or whose record names another resolver operator. A CCIP client sends such a name only when the gateway's L1 node lags the client's node after a registration or a change of operator, or when `OXIDE_RESOLVER_NAME_REGISTRY_ADDRESS` or `OXIDE_RESOLVER_OPERATOR_ADDRESS` does not match what the Resolver module reads. In all other cases the on-chain resolver reverts before the gateway call.

The gateway answers 500 (outcome `internal_error`) before the [handover indexer](#handover-index) has run for this operator, when it finds no handover of the account to this operator, when its key does not open the handover, or when the opened shared secret does not match the record's shared secret commitment. It refuses these names before it allocates a nonce.

Which address the limiter buckets by depends on `OXIDE_RESOLVER_PROXY_KIND`, and every value is load-bearing: pick the wrong hop and a client either forges its own bucket per request or every client collapses into a single bucket keyed by the proxy's address. The prod gateway sits behind CloudFront in front of API Gateway (`cloudfront`), reading `CloudFront-Viewer-Address` — set by CloudFront itself, unforgeable by the client.

## Handover index

The indexer keeps, in the store, the latest handover of each account to this operator in the AccountMetadataRegistry that the NameRegistry points at, and a cursor: the last block the index covers. Each run reads the operator's `ResolverSharedSecretSealed` events from the block after the cursor up to 12 blocks below the head. The first run for a registry and operator starts 50,400 blocks, one week of 12-second slots, below that depth. It reads 10,000 blocks per `eth_getLogs` and starts no query after 90 seconds, so a backfill takes several runs. A chunk's handovers and the cursor move in one store transaction. The registry does not check a handover, so the indexer skips an event whose bytes are not 1,714 long, a handover's length. Deployments run the indexer as its own Lambda every 5 minutes: the Lambda Web Adapter posts each scheduled event to `POST /events`, and a run that fails answers 500.

A resolve takes the account's handover from the index, with no L1 read. When the index holds none, or the indexed one does not open to the record's shared secret, the resolve reads the account's latest handover in the blocks after the cursor: one `eth_blockNumber` and one `eth_getLogs`, or 10,000-block queries when the RPC refuses a longer range. Before the indexer's first run there is no cursor, and the gateway refuses the name without reading L1. The gateway checks every handover against the record, from the index or from L1, so the index never decides a shared secret on its own.

Each L1 read logs `handover index miss` with its `reason` (`not_indexed` or `indexed_mismatch`), the registry, account and operator, and the block range. It logs at warn level, as `handover index miss: the index is behind`, when the range is longer than 10,000 blocks. A name refused for want of a cursor logs `handover index miss: the indexer has not run` at warn level, with the reason `no_cursor`.

## Configuration

| env var                                                 | required          | meaning                                                                                                                                                                                         |
| ------------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OXIDE_RESOLVER_MODE` | no | `local` (default) / `gateway` / `indexer` |
| `OXIDE_RESOLVER_PRIVATE_KEY`                            | not in `indexer`  | the operator's MLKEM1024-P384 private key (32-byte hex), whose public key its entry publishes |
| `OXIDE_RESOLVER_OPERATOR_ADDRESS` | yes | the L1 address that keys this operator's entry in the AccountMetadataRegistry (the `setResolverOperator` caller); records and handovers name it |
| `OXIDE_RESOLVER_NAME_REGISTRY_ADDRESS`                  | yes               | NameRegistry contract address — record reads go through it                                                                                                                                      |
| `OXIDE_RESOLVER_ADDRESS`                                | not in `indexer`  | Resolver module this service answers for, and the only EIP-3668 sender the gateway accepts. The service predicts SIPAs on its `DEPOSIT_SIPA_FACTORY`                                                                                                                                                                                                                                                                                                                                                                    |
| `OXIDE_RESOLVER_L1_RPC_URL`                             | yes               | L1 RPC                                                                                                                                                                                          |
| `OXIDE_RESOLVER_DATA_DIR` | without `_DB_URL` | data directory of the LMDB store |
| `OXIDE_RESOLVER_DEPOSIT_TOKENS` | not in `indexer` | comma-separated ERC20s a SIPA may be funded with. The gateway refuses a name when no portal of these tokens is open |
| `OXIDE_RESOLVER_DB_URL` | `gateway`, `indexer` | shared SQL store (`postgres://…`); absent in `local` mode → LMDB under the data dir |
| `OXIDE_RESOLVER_DB_CA_PATH`                             | no                | CA bundle the SQL store's TLS certificate is verified against; the image defaults it to a baked AWS bundle. Unset → no TLS (local Postgres)                                                     |
| `OXIDE_RESOLVER_REDIS_URL` | not in `indexer` | shared rate-limiter store (`rediss://…`); `memory:` keeps the limiter in process in `local` mode |
| `OXIDE_RESOLVER_PROVER_THREADS`                         | no                | proving threads (default `min(16, cores)`)                                                                                                                                                      |
| `OXIDE_RESOLVER_NOIR_EXECUTE_BINARY_PATH`               | no                | `noir-execute` binary from a noir release that solves the circuit witness natively, faster than the wasm solver noir_js bundles and to the same witness; the image bakes one and points here. Unset → wasm |
| `OXIDE_RESOLVER_HTTP_HOST` / `OXIDE_RESOLVER_HTTP_PORT` | no                | listener bind address (default `127.0.0.1:8081`; `0` picks an ephemeral port)                                                                                                                   |
| `OXIDE_RESOLVER_RATE_REQUESTS_PER_HOUR`                 | no                | resolves allowed per `(IP, name)` per hour (default 100)                                                                                                                                        |
| `OXIDE_RESOLVER_PROXY_KIND`                             | no                | `none` \| `apigw` \| `cloudfront`: which ingress fronts the listener, and so where the client IP for rate-limit bucketing comes from. Defaults to `apigw` in gateway mode and `none` in local mode. |

`OXIDE_RESOLVER_{PRIVATE_KEY,DB_URL,REDIS_URL,L1_RPC_URL}_SECRET_ID` are accepted in place of the values themselves: each names an AWS Secrets Manager secret fetched at startup. That is how the Lambda-hosted gateway and indexer are configured — a value in Lambda env config would be readable via `GetFunctionConfiguration`.

## Tests

`pnpm test` runs the LMDB leg of the store contract suite, on Node 24.22 or later for the native MLKEM1024-P384. The Postgres leg and the Redis suites need live backing services, and skip themselves when not pointed at one:

```bash
docker run --rm -d -p 5432:5432 -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16-alpine
docker run --rm -d -p 6379:6379 valkey/valkey:7-alpine
OXIDE_TEST_PG_URL=postgres://postgres@localhost:5432/postgres \
OXIDE_TEST_REDIS_URL=redis://localhost:6379 pnpm test
```
