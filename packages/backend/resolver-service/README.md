# @oxide/resolver-service

The SIPA resolver resolves an ENS name to a counterfactual **SIPA** (Segregated Incoming Payment Address). It is an EIP-3668 CCIP HTTP gateway (`node dist/main.js`). Per request it reads the name's account and the account's user record through the NameRegistry, opens the resolver shared secret that the account sealed to this operator, allocates the next `(user, day)` nonce, derives the salt, `recipientCommitment` and `recoveryCommitment`, generates the resolver-circuit honk proof, and returns the `(proof, publicInputs)` blob that the SIPAResolver's `resolveWithProof` consumes to yield the SIPA. [Resolver shared secret](../../../internal-docs/oxide-periphery/resolver-shared-secret.md) defines the shared secret, its handover and the salt.

The account's shared secret reaches the gateway in the account's latest `ResolverSharedSecretSealed` event for this operator, sealed with HPKE MLKEM1024-P384. The gateway opens it with the operator's current key, or else with a retired one, and refuses the request when the shared secret's commitment differs from the record's. It keeps the handovers it read, which are public, in the Redis at `OXIDE_RESOLVER_REDIS_URL` for a day, and stores no shared secret. It opens handovers with the runtime's native MLKEM1024-P384, so it needs Node 24.22 or later and refuses to boot without it.

The resolver does not watch, broadcast or announce SIPAs. The recipient wallet derives the same salt from its shared secret, checks the SIPA of each nonce of a day for funds, and broadcasts the sweeps. Nonces of a `(user, day)` start at 0. A nonce can have no funded SIPA: an unpaid resolve or a failed request still uses it. Wallets must scan past empty nonces.

| `OXIDE_RESOLVER_MODE` | store | rate limiter |
| --------------------- | ------------------------------------------------- | ----------------------------------------------- |
| `local` (default)     | LMDB at `_DATA_DIR` (Postgres when `_DB_URL` set) | Redis at `_REDIS_URL`, or `memory:` in-process  |
| `gateway`             | Postgres at `_DB_URL`                             | Redis at `_REDIS_URL`                           |

`local` runs one process, for dev and e2e. `gateway` is one instance of the Lambda fleet: the instances share one SQL store, so the gateway capacity is the instance count. The store holds only the nonce counters. Each process drops the counters of past days once a day.

The per-`(IP, name)` rate limiter is enforced strictly: while its store is unreachable every resolve is refused (503) rather than admitted unchecked.

The gateway refuses a name with 409 (outcome `undepositable_portal`) when the forwarding table of the deposit SIPA factory serves a rollup version other than the user record's, or when no deposit token has a table row whose portal is open on the canonical rollup. This stops payers from funding a SIPA on an old rollup.

The gateway answers 400 (outcome `invalid_request`) to a request whose `{data}` is not `resolve(bytes,bytes)` calldata that wraps `addr(bytes32)`, or whose POST body is not JSON `{sender, data}`. It does not log this answer at error level, so a scanner does not look like a gateway fault.

The gateway answers 404 (outcome `unknown_name`), with no error log, to a name with no owner in the NameRegistry, with no record in the current metadata registry, or whose record names another resolver operator. A CCIP client sends such a name only when the gateway's L1 node lags the client's node after a registration or a change of operator, or when `OXIDE_RESOLVER_NAME_REGISTRY_ADDRESS` or `OXIDE_RESOLVER_OPERATOR_ADDRESS` does not match what the Resolver module reads. In all other cases the on-chain resolver reverts before the gateway call.

The gateway answers 500 (outcome `internal_error`) when it finds no handover of the account to this operator, when none of its keys opens the handover, or when the opened shared secret does not match the record's shared secret commitment. It refuses these names before it allocates a nonce.

Which address the limiter buckets by depends on `OXIDE_RESOLVER_PROXY_KIND`, and every value is load-bearing: pick the wrong hop and a client either forges its own bucket per request or every client collapses into a single bucket keyed by the proxy's address. The prod gateway sits behind CloudFront in front of API Gateway (`cloudfront`), reading `CloudFront-Viewer-Address` — set by CloudFront itself, unforgeable by the client.

## Configuration

| env var                                                 | required          | meaning                                                                                                                                                                                         |
| ------------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OXIDE_RESOLVER_MODE` | no | `local` (default) / `gateway` |
| `OXIDE_RESOLVER_PRIVATE_KEY`                            | yes               | the operator's MLKEM1024-P384 private key (32-byte hex), whose public key its entry publishes; then, comma-separated and newest first, its retired keys, which open handovers sealed before a key rotation |
| `OXIDE_RESOLVER_OPERATOR_ADDRESS` | yes | the L1 address that keys this operator's entry in the AccountMetadataRegistry (the `setResolverOperator` caller); records and handovers name it |
| `OXIDE_RESOLVER_HANDOVER_FROM_BLOCK` | no | the first L1 block searched for `ResolverSharedSecretSealed`, at or before the AccountMetadataRegistry's deployment (default 0) |
| `OXIDE_RESOLVER_NAME_REGISTRY_ADDRESS`                  | yes               | NameRegistry contract address — record reads go through it                                                                                                                                      |
| `OXIDE_RESOLVER_ADDRESS`                                | yes               | Resolver module this service answers for, and the only EIP-3668 sender the gateway accepts. The service predicts SIPAs on its `DEPOSIT_SIPA_FACTORY`                                                                                                                                                                                                                                                                                                                                                                    |
| `OXIDE_RESOLVER_L1_RPC_URL`                             | yes               | L1 RPC                                                                                                                                                                                          |
| `OXIDE_RESOLVER_DATA_DIR` | without `_DB_URL` | data directory of the LMDB store |
| `OXIDE_RESOLVER_DEPOSIT_TOKENS` | yes | comma-separated ERC20s a SIPA may be funded with. The gateway refuses a name when no portal of these tokens is open |
| `OXIDE_RESOLVER_DB_URL` | gateway | shared SQL store (`postgres://…`); absent in `local` mode → LMDB under the data dir |
| `OXIDE_RESOLVER_DB_CA_PATH`                             | no                | CA bundle the SQL store's TLS certificate is verified against; the image defaults it to a baked AWS bundle. Unset → no TLS (local Postgres)                                                     |
| `OXIDE_RESOLVER_REDIS_URL` | yes | shared rate-limiter store and handover cache (`rediss://…`); `memory:` keeps both in process in `local` mode |
| `OXIDE_RESOLVER_PROVER_THREADS`                         | no                | proving threads (default `min(16, cores)`)                                                                                                                                                      |
| `OXIDE_RESOLVER_NOIR_EXECUTE_BINARY_PATH`               | no                | `noir-execute` binary from a noir release that solves the circuit witness natively, faster than the wasm solver noir_js bundles and to the same witness; the image bakes one and points here. Unset → wasm |
| `OXIDE_RESOLVER_HTTP_HOST` / `OXIDE_RESOLVER_HTTP_PORT` | no                | listener bind address (default `127.0.0.1:8081`; `0` picks an ephemeral port)                                                                                                                   |
| `OXIDE_RESOLVER_RATE_REQUESTS_PER_HOUR`                 | no                | resolves allowed per `(IP, name)` per hour (default 100)                                                                                                                                        |
| `OXIDE_RESOLVER_PROXY_KIND`                             | no                | `none` \| `apigw` \| `cloudfront`: which ingress fronts the listener, and so where the client IP for rate-limit bucketing comes from. Defaults to `apigw` in gateway mode and `none` in local mode. |

`OXIDE_RESOLVER_{PRIVATE_KEY,DB_URL,REDIS_URL}_SECRET_ID` are accepted in place of the values themselves: each names an AWS Secrets Manager secret fetched at startup. That is how the Lambda-hosted gateway is configured — a value in Lambda env config would be readable via `GetFunctionConfiguration`.

## Tests

`pnpm test` runs the LMDB leg of the store contract suite, on Node 24.22 or later for the native MLKEM1024-P384. The Postgres leg and the Redis suites need live backing services, and skip themselves when not pointed at one:

```bash
docker run --rm -d -p 5432:5432 -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16-alpine
docker run --rm -d -p 6379:6379 valkey/valkey:7-alpine
OXIDE_TEST_PG_URL=postgres://postgres@localhost:5432/postgres \
OXIDE_TEST_REDIS_URL=redis://localhost:6379 pnpm test
```
