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

# Top the slot's FPCs up without deploying (same secrets minus the OIDC and ClaimFPC ones)
pnpm run:fund -n testnet
pnpm run:fund -n testnet --recipient 0x1e19... --amount 50   # one named FPC, 50 fee juice
```

A manual run loads `.env` from this directory; `.env.example` lists the keys and the table below describes them. In CI the secrets come from SSM through `.github/scripts/contracts-deploy.sh`; never commit a real key.

## Network defaults

| Network | Node URL                              | L1 RPC URL                                                | L1 Chain ID |
| ------- | ------------------------------------- | --------------------------------------------------------- | ----------- |
| sandbox | http://localhost:8080                 | http://localhost:8545                                     | 31337       |
| testnet | https://v5.testnet.rpc.aztec-labs.com | public Sepolia (override via `L1_RPC_URL_TESTNET`)        | 11155111    |
| mainnet | requires `--nodeUrl` (no default)     | requires `L1_RPC_URL_MAINNET` / `--l1RpcUrl` (no default) | 1           |

Override any of these with `--nodeUrl`, `--l1RpcUrl` or `--l1ChainId`.

## The step graph

The deployer (`scripts/deploy.ts`, on the declarative framework at `@aztec/aztec/deploy`) declares the whole step graph and always walks all of it — there is no per-contract scoping and no force flag. Idempotency is on-chain: every address is deterministic in (artifact, config, slot salt), so a step whose contract is already live no-ops, and changing an artifact or a config moves that contract's address and redeploys just it. On sandbox it pays deploys through Aztec's canonical SponsoredFPC, while the `sponsorFPC` registry slot is still Obsidion's custom FPC.

| Step                         | What it does                                                                            |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `sponsorFPC`                 | Deploy our Sponsored FPC                                                                |
| `oidcKeyRegistry`            | Deploy the OIDC key registry                                                            |
| `oidc:aud:*` / `oidc:jwks:*` | Seed the allowed `aud`s + current Google/Apple JWK sets (add-only; rotation is cron's)  |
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
| `-h, --help`       | Show help message                                                    | -                                                  |

## Contracts

| Contract          | Description                                                            |
| ----------------- | ---------------------------------------------------------------------- |
| `sponsorFPC`      | Sponsored Fee Payment Contract (unconditional sponsor)                 |
| `passwordFPC`     | Password-gated FPC (testnet/mainnet; pays the deploy and the JWK cron) |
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
| `CLAIM_FPC_PASSWORD`                     | ClaimFPC configure password                                    | For testnet/mainnet deploys (sandbox has a built-in default); not the fund run |
| `FPC_FEE_JUICE_AMOUNT` / `FPC_MIN_BALANCE` | Default FPC float and threshold (wei)                        | Optional                                             |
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

Sandbox deploys pay through Aztec's canonical SponsoredFPC (free in sandbox). Testnet/mainnet deploys pay through `passwordFPC`, which the run bootstraps before the step graph: fee juice is bridged from L1 (`L1_PRIVATE_KEY`) to the FPC's counterfactual address, and one batch claims it and deploys the contract, paid for by the contract being deployed. The admin signs every deploy transaction and holds no fee juice. `passwordFPC` is therefore not a step in the table above, and is not topped up by the deploy at all: a dry reserve fails the run rather than bridging, since nobody runs a deploy in order to refill an FPC. Refilling it is the fund run's job (below). The remaining `fund:*` steps bridge a float into each other FPC; mainnet deliberately leaves `sponsorFPC` unfunded.

### Funding without deploying

`pnpm run:fund` (`scripts/fund.ts`, on `src/fund.ts`) tops the slot's FPCs up and nothing else: no graph walk, no OIDC seeding, no envelope. Without `--recipient` it keeps the slot's `passwordFPC`, `claimFpc` and (off mainnet) `sponsorFPC` at the floats the deploy bridges, each only when its public fee-juice balance is below that FPC's threshold. `--recipient <address>` (repeatable) names FPCs instead — a retired ClaimFPC generation, or one from another slot — sized by `--amount` / `--threshold` (whole fee juice) or the default float. Every recipient must already be live on chain; the run refuses an address with no contract rather than strand the juice.

`passwordFPC` refuels itself: the run bridges to its address and sends the contract's `refuel`, which claims the deposit and pays for the claim out of it — the one thing that works at a balance of zero. The other FPCs are funded through the framework's fund steps, paid for through `passwordFPC` (sandbox: the canonical SponsoredFPC), so a run that names other FPCs still needs a non-empty `passwordFPC`. Both paths record their bridge claims in the deploy's own `.deploy-state/<network>/` files, so an interrupted claim resumes on the next run of either, and a deposit a bootstrap left unconsumed is consumed here.

In CI, **Fund FPCs** (`.github/workflows/fund-fpcs.yml`) dispatches this for dev and staging with the tier's deploy secrets; from a workstation it is `scripts/deployctl contracts fund --target <tier>`. Mainnet runs `pnpm run:fund:mainnet` with the operator's funded key, the way it is deployed.

An interrupted L1→L2 bridge claim resumes from `.deploy-state/<network>/state.json` in this package for the graph's own bridges and from `passwordFpcBootstrap.json` beside it for the bootstrap's (both gitignored); CI round-trips them through S3. The bootstrap's record is a marker before the L1 send and the claim once it mines, so a crash in between strands that deposit and the next run refuses until an operator clears the marker; every record is checked against the fee-juice message nullifier, and one that is still live — for this FPC once it is whole, for another address, or for another chain — refuses the run by name rather than being dropped. A run moves either file over once from an older checkout's `packages/backend/.deploy-state`, and refuses when a file exists in two places.

### Deployment record

When the pipeline supplies `MANIFEST_SLICE_PATH` + `DEPLOY_SOURCE_COMMIT`, the run emits its manifest-slice envelope — per-contract address + class id, the ClaimFPC config meta, and the zkJWT vkey hash — which the profile publish composes into the config document clients boot from. Without the pair the run is chain-only: deterministic addresses plus the on-chain inventory are the record.

Re-running is safe at any time: the on-chain inventory decides whether a step deploys. A restarted sandbox is handled the same way: the recorded addresses no longer exist on-chain, so the whole graph deploys fresh.

## Tests

`pnpm test` runs the sandbox-free suite. `pnpm test:fpc` runs the FPC helper integration tests (bootstrap, refuel, bridging) against a running sandbox.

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
