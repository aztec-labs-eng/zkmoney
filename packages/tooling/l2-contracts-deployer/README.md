# L2 contract deployer

`@obsidion/l2-contracts-deployer` deploys, seeds and funds the Obsidion L2 (Aztec) contract graph on sandbox, testnet and mainnet. It sends L1 transactions only to bridge fee juice and to check Oxide's account factory; it deploys no L1 contracts. The contract sources and artifacts live in `@obsidion/contracts`; this package consumes them. The sandbox deploy runs through `pnpm deploy:contracts` in [`@obsidion/sandbox-env`](../sandbox-env/README.md), which supplies the sandbox's oxide pointer and domain-owner key.

## Quick start

```bash
cd packages/tooling/l2-contracts-deployer

# Full testnet deployment (always the whole contract graph)
export ADMIN_SECRET_KEY="0x..."
export L1_PRIVATE_KEY="your-l1-private-key"
export FPC_PASSWORD="..."
export CLAIM_FPC_PASSWORD="..."
export OXIDE_MANIFEST_URL="https://..."
export OXIDE_PORTAL="0x..."
pnpm run:deploy -n testnet
```

A manual run loads `.env` from this directory; `.env.example` lists the keys and the table below describes them. In CI the secrets come from SSM through `packages/tooling/deployctl/bash/contracts/run_contract_deployer.sh`; never commit a real key.

## Network defaults

| Network | Node URL                              | L1 RPC URL                                                | L1 Chain ID |
| ------- | ------------------------------------- | --------------------------------------------------------- | ----------- |
| sandbox | http://localhost:8080                 | http://localhost:8545                                     | 31337       |
| testnet | `NODE_URL_TESTNET`, else the sdk pin  | public Sepolia (override via `L1_RPC_URL_TESTNET`)        | 11155111    |
| mainnet | requires `--nodeUrl` (no default)     | requires `L1_RPC_URL_MAINNET` / `--l1RpcUrl` (no default) | 1           |

Override any of these with `--nodeUrl`, `--l1RpcUrl` or `--l1ChainId`.

## Shared playground ClaimFPC maintenance

`Maintain Playground ClaimFPC` has a daily preflight and a manual recovery path from `main`, with no dispatch inputs. **New deposits are blocked in code.** Manual recovery can run only the existing `fund:claimFpc` step to claim a verified Sepolia deposit, using the wallet's existing PasswordFPC. The hosted job never reads an L1 signing key or uses a Portal-owner key or fee-asset faucet. The wallet deploy still seeds ClaimFPC; dedicated relayers still use their own funding mode.

The job uses the verified assignments in `obsidion-plyg-manifest-<account>/playgrounds/relayers/assignments.json`. A missing, removed, or dedicated assignment is not eligible, and an `inFlight` reconciliation stops the job. The active wallet is the current entry of `profiles/v6/current.json` in that playground's config-service bucket. Its immutable app manifest URL and bytes, DAI Portal and ClaimFPC address must match the verified assignment. A published candidate is not sufficient. The job also verifies the L1 chain and genesis, Registry and Portal rollup, the registered ClaimFPC's class and salt, and the configured wallet node before funding.

The intended new-deposit limit is 10,000 Fee Juice per 24 hours per playground, only below 100 Fee Juice. The private, versioned deploy-state bucket holds `<scope>/v6/claim-fpc-topup.json`. Conditional writes reserve an attempt before submission and cap recovery at three total attempts. The job saves the L2 claim hash as soon as the wallet reports it and records completion only after the same protected node confirms successful execution at checkpoint or later. A recovery run can consume only its saved `fund:<recipient>` claim, not create a deposit. The job refuses to start while the wallet's initial ClaimFPC claim is pending in the original deploy state.

### Recover a claim

Use one scope at a time. Hold `deploy-plyg` while inspecting or changing state. Verify the active shared assignment, immutable wallet revision, Sepolia rollup, DAI Portal, ClaimFPC address, amount, and original L1 deposit. Check the L2 receipt and the message nullifier against that exact deposit, and rule out an in-flight claim. Then update only the matching journal with its current ETag:

- **Consumed:** Record `complete` with the successful checkpointed L2 claim hash and completion time. If `running` already holds that hash, a scoped manual rerun only polls it and records success; it never submits a transaction.
- **Confirmed unconsumed:** Restore `pending` with the verified framework claim (`claimAmount`, `claimSecret`, `messageLeafIndex`) and keep its existing identity, start time and attempt count. If `running` holds a prior hash, prove that transaction cannot execute before moving it to `pending` without the hash. Set `PLAYGROUND_CLAIM_FPC_RECOVERY_SCOPE` in `playground-funding` to the one `plyg-<name>` scope and dispatch the workflow from `main`. Unset the variable when finished.
- **Uncertain, still in flight, or missing a verified claim secret:** Leave `running` in place. A timeout while waiting for a checkpoint leaves the claim hash in the journal for polling on a manual rerun. An interrupted or failed claim moves no journal back to `pending` automatically. Never clear a marker just to retry.

### Enablement

The workflow stays disabled unless the repository variable `PLAYGROUND_CLAIM_FPC_TOPUP_ENABLED` is `true`. Do not set it until the deployment workflow records only verified shared workers as assignments and promotes the exact immutable wallet revision to `profiles/v6/current.json`. Activation, promotion, wallet funding, assignment switches, and teardown must share the existing `deploy-plyg` concurrency group without canceling an in-progress run. Before a wallet deploy can seed ClaimFPC or a switch or teardown can invalidate recovery, have that stage check `<scope>/v6/claim-fpc-topup.json` under the same lock and refuse `running` or `pending`. Disabling a playground removes its assignment; it does not delete the recovery record.

Protect `playground-funding` so only reviewed `main` code can obtain `AWS_CLAIM_FPC_TOPUP_ROLE`. Define the `PLAYGROUND_CLAIM_FPC_NODE_BINDINGS` environment secret as JSON keyed by scope, with values `{"url":"https://node.example/","apiKey":"…"}` (omit `apiKey` for an unauthenticated node). Each URL and key are approved together. The wallet profile must match the protected URL before any node request. Preflight and claim use that binding, with a deadline and no redirects.

Bind a two-hour role to the environment. Allow reads of the catalog, candidate, profile, original deploy state, and scoped SSM facts and L1 RPC. For claim recovery, also allow reading the wallet admin and PasswordFPC parameters. Allow prefix-scoped bucket listing for missing-object checks. Restrict writes to ClaimFPC journals, with conditional writes and no deletes. Do not grant access to L1 signing keys, source Portal owners, domain owners, deploy roles, or periphery publication writes.

The pinned SDK writes `state.json` by local atomic rename after the deposit returns and offers no write-through checkpoint callback. The ordinary deploy runner uploads its files after exit; a hosted runner's disk and S3 copies are not durable across interruption. To enable new deposits, Step 8 or a follow-up must supply protected write-through `stateDir` storage with atomic rename and recovery after runner loss, or an upstream durable checkpoint seam. Show that the claim can be recovered even if a runner dies between L1 submission and checkpointing (for example, by durably recording the claim secret and intent before L1 submission). Rehearse that failure and the completed low-balance non-anchor path before wiring in any new-deposit capability or granting a capped Sepolia funder key. The workflow toggle alone does not enable deposits.

## The step graph

The deployer (`scripts/deploy.ts`, on the declarative framework at `@aztec-labs/aztec/deploy`) declares the whole step graph and always walks all of it — there is no per-contract scoping and no force flag. Idempotency is on-chain: every address is deterministic in (artifact, config, slot salt), so a step whose contract is already live no-ops, and changing an artifact or a config moves that contract's address and redeploys just it. On sandbox it pays deploys through Aztec's canonical SponsoredFPC, while the `sponsorFPC` registry slot is still Obsidion's custom FPC.

| Step                         | What it does                                                                            |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `sponsorFPC`                 | Deploy our Sponsored FPC                                                                |
| `oidcKeyRegistry`            | Deploy the OIDC key registry                                                            |
| `oidc:aud:*` / `oidc:jwks:*` | Seed the allowed `aud`s + current Google/Apple JWK sets (add-only; never rotated)       |
| `claimFpc`                   | Deploy ClaimFPC (universal deploy at a fixed salt; checked against the address pin)     |
| `claimFpc:configure`         | One-shot configure; a live instance with drifted config fails loud                      |
| `fund:*`                     | Bridge a fee-juice float into each FPC below threshold (`sponsorFPC` never on mainnet)  |

## Options

| Option             | Description                                                          | Default                                            |
| ------------------ | -------------------------------------------------------------------- | -------------------------------------------------- |
| `-n, --network`    | Target network: sandbox, testnet, mainnet                            | sandbox                                            |
| `--version`        | Version slot                                                         | `CONTRACT_SERVICE_VERSION` (the slot clients read) |
| `--nodeUrl`        | Aztec node URL                                                       | per network                                        |
| `--l1RpcUrl`       | L1 RPC URL for fee bridging                                          | per network                                        |
| `--l1ChainId`      | L1 chain ID                                                          | per network                                        |
| `--adminSecretKey` | Admin account secret key (hex)                                       | from env                                           |
| `--dryRun`         | Print the resolved deploy params and exit (deploys/persists nothing) | false                                              |
| `--plan`           | Resolve every address and write the envelope (funds/sends nothing)   | false                                              |
| `-h, --help`       | Show help message                                                    | -                                                  |

## Contracts

| Contract          | Description                                                            |
| ----------------- | ---------------------------------------------------------------------- |
| `sponsorFPC`      | Sponsored Fee Payment Contract (unconditional sponsor)                 |
| `passwordFPC`     | Password-gated FPC (testnet/mainnet; pays the deploy)                  |
| `oidcKeyRegistry` | OIDC key registry for email paylink JWT verification                   |
| `claimFpc`        | Skim-funded FPC sponsoring paylink claims                              |

## Environment variables

| Variable                                 | Description                                                    | Required                                             |
| ---------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------- |
| `ADMIN_SECRET_KEY`                       | Secret key for admin account                                   | Always (never auto-generated; create out-of-band)    |
| `OXIDE_MANIFEST_URL`                     | Oxide deployment manifest: a URL, or a local file path         | Always                                               |
| `OXIDE_PORTAL`                           | Portal of the manifest entry to pin                            | Always                                               |
| `L1_PRIVATE_KEY`                         | L1 private key for fee bridging                                | For testnet/mainnet                                  |
| `FPC_PASSWORD`                           | PasswordFPC secret (≤31 printable ASCII; baked immutably)      | For testnet/mainnet                                  |
| `CLAIM_FPC_PASSWORD`                     | ClaimFPC configure password                                    | For testnet/mainnet (sandbox has a built-in default) |
| `CLAIM_FPC_DOMAIN_OWNER_PUBKEY`          | Domain-owner pubkey bound into the ClaimFPC config             | One of the domain-owner sources                      |
| `CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN`     | KMS key the pubkey is read from                                | One of the domain-owner sources                      |
| `OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY` | Locally held domain-owner key (sandbox)                        | One of the domain-owner sources                      |
| `ACCOUNT_SERVICE_URL`                    | account-service whose `/domain/info` exposes the pubkey        | One of the domain-owner sources                      |
| `NODE_URL_MAINNET`                       | Aztec node URL (mainnet)                                       | For mainnet (or `--nodeUrl`; no default)             |
| `L1_RPC_URL_MAINNET`                     | L1 RPC URL (mainnet)                                           | For mainnet (or `--l1RpcUrl`; no default)            |
| `L1_RPC_URL_TESTNET`                     | L1 RPC URL (testnet)                                           | Optional (falls back to public Sepolia)              |
| `GOOGLE_CLIENT_ID`                       | Google OAuth client ID(s), comma-separated                     | For oidcKeyRegistry                                  |
| `GOOGLE_CLIENT_ID_SANDBOX`               | Google OAuth client ID(s) (sandbox override)                   | Optional                                             |
| `GOOGLE_CLIENT_ID_TESTNET`               | Google OAuth client ID(s) (testnet override)                   | Optional                                             |
| `GOOGLE_CLIENT_ID_MAINNET`               | Google OAuth client ID(s) (mainnet override)                   | Optional                                             |
| `APPLE_AUD`                              | Apple Sign-In audience                                         | Default: xyz.obsidion.mobile                         |
| `MANIFEST_SLICE_PATH`                    | Where the run writes its contracts envelope                    | Set by the pipeline, paired with the next            |
| `DEPLOY_SOURCE_COMMIT`                   | Commit the profile entry is keyed by                           | Set by the pipeline, paired with the previous        |

## Redeploying a changed contract

There is nothing to force: a contract's address is deterministic in (artifact, config, slot salt), so changing its artifact or config moves the address and the next run deploys the new instance, while everything unchanged no-ops. To redeploy everything, use a fresh `--version` slot.

## How it works

### Fee payment

Sandbox deploys pay through Aztec's canonical SponsoredFPC (free in sandbox). Testnet/mainnet deploys pay through `passwordFPC`, which the run bootstraps before the step graph: fee juice is bridged from L1 (`L1_PRIVATE_KEY`) to the FPC's counterfactual address, and one batch claims it and deploys the contract, paid for by the contract being deployed. The admin signs every deploy transaction and holds no fee juice. `passwordFPC` is therefore not a step in the table above, and is not topped up by the deploy at all: a dry reserve fails the run rather than bridging, since nobody runs a deploy in order to refill an FPC. The contract carries a `refuel` entrypoint for an operator top-up tool. The remaining `fund:*` steps bridge a float into each other FPC; mainnet deliberately leaves `sponsorFPC` unfunded.

An interrupted L1→L2 bridge claim resumes from `.deploy-state/<network>/state.json` in this package for the graph's own bridges and from `passwordFpcBootstrap.json` beside it for the bootstrap's (both gitignored); CI round-trips them through S3. The bootstrap's record is a marker before the L1 send and the claim once it mines, so a crash in between strands that deposit and the next run refuses until an operator clears the marker; every record is checked against the fee-juice message nullifier, and one that is still live — for this FPC once it is whole, for another address, or for another chain — refuses the run by name rather than being dropped. A run moves either file over once from an older checkout's `packages/backend/.deploy-state`, and refuses when a file exists in two places.

### Deployment record

When the pipeline supplies `MANIFEST_SLICE_PATH` + `DEPLOY_SOURCE_COMMIT`, the run emits its manifest-slice envelope — per-contract address + class id, the ClaimFPC config meta, and the zkJWT vkey hash — which the profile publish composes into the config document clients boot from. Without the pair the run is chain-only: deterministic addresses plus the on-chain inventory are the record.

Re-running is safe at any time: the on-chain inventory decides whether a step deploys. A restarted sandbox is handled the same way: the recorded addresses no longer exist on-chain, so the whole graph deploys fresh.

## Tests

`pnpm test` runs the sandbox-free suite. `pnpm test:fpc` runs the FPC helper integration tests against a running sandbox.

## Troubleshooting

### "no oxide manifest pointer"

Every network takes the oxide manifest from `OXIDE_MANIFEST_URL` and `OXIDE_PORTAL`. On sandbox, run `pnpm deploy:contracts` in `@obsidion/sandbox-env`, which sets both.

### "L1_PRIVATE_KEY env is required"

Testnet/mainnet deployments bridge fee juice from L1: set `L1_PRIVATE_KEY`.

### "GOOGLE_CLIENT_ID is not set"

The oidcKeyRegistry deploy requires Google OAuth setup. Google issues one client id per application type, so list every client whose id_tokens must claim — the iOS client for mobile, the Web client for the web wallet:

```bash
export GOOGLE_CLIENT_ID="<ios-client-id>,<web-client-id>"
```

### "ADMIN_SECRET_KEY is required"

The deployer never auto-generates the admin key (it would leak to logs). Generate one out-of-band — e.g. `openssl rand -hex 32` — and set `ADMIN_SECRET_KEY`.
