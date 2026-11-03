# How to run a relayer

A [relayer](/docs/glossary#oxide-relayer) is an operator in the zk.money system that moves a
deposit into the network and releases a withdrawal back out to Ethereum, paying the Ethereum gas
for both so that a user does not have to.

No operator can move your funds, and no privileged admin role exists in the system. **However, an
operator like an [Oxide enclave](/docs/trust) or a relayer can go offline, and zk.money does not run
relayers, so this page tells you how to run one yourself if need be.**

**This is an advanced operation, and you do not need to do this to use zk.money on web or on
desktop.** It is written for developers (or their agents) and assumes you already know Docker,
Ethereum, and the Aztec Network. A relayer pays the Ethereum gas on every transaction it sends,
out of an account you fund and control, and earns the fees on the work it does first.

## What you need

- Docker.
- An Ethereum RPC URL. For `l1-operations` it must support `eth_simulateV1` with validation; the
  relayer checks at startup. Do not use a Flashbots URL here.
- An Aztec v6 node URL. The Aztec mainnet RPC also needs an API key.
- A dedicated Ethereum account, funded with ETH for gas. This account pays the gas and receives the
  rewards.
- The releases list and the portal address of the deployment you want to serve. Both are given
  below.

The relayer keeps its cursors and transaction state in `/data/oxide-relayer-{portal}.sqlite3`, one
file for each portal it serves. Always mount `/data`, or replacing the container loses that state.

## What a relayer does

A relayer runs one or more **modes**. Enable them with `--modes`, comma-separated. The default is
`l1-operations`. Every mode uses the same signer.

| Mode | What it does | Reward | Who should enable it |
| --- | --- | --- | --- |
| `l1-operations` | Executes the Ethereum transactions users request from the Aztec Network, such as sweeping a deposit or releasing a withdrawal. Serves every deployment on the rollup of `--portal`. | The payout of each operation, in an accepted payout token. | Everyone. |
| `fpc-funding` | Converts the fees the portal collects into fee juice for the contract that pays network fees inside zk.money. | A bounty in the portal's token. | Everyone. |
| `epoch-proofs` | Asks your Aztec prover node to prove withdrawals early, then claims the prover tips. | Prover tips and the prover subsidy, in the portal's token. | Operators who run an Aztec v6 prover node. Needs extra prover setup; see below. |

### How `l1-operations` works

A user's action on the Aztec Network publishes an L1 operation: an Ethereum call, a payout token,
and a condition such as "after the epoch of this withdrawal is proven". When the condition holds,
the relayer screens the addresses, simulates the call, and executes it through the
`OperationExecutor` contract. That contract reverts if the payout does not cover the gas. To release
a withdrawal, the relayer also gets a signature from the deployment's enclave.

The Aztec transaction that carries an operation is available only for a short time. Keep the
relayer running, so that it sees each operation in time.

### How `fpc-funding` works

Every deposit and withdrawal pays a small fee into the `FPCFunder` contract. The relayer calls it to
swap those fees into fee juice and bridge them to the fee-paying contract on the Aztec Network. The
bounty rises from 0.01% to 10% over the 24 hours after the last call. Only one call per Ethereum
block succeeds.

### How `epoch-proofs` works

When the prover tips and subsidy pay for an early proof, the relayer asks your prover node to prove
the epoch up to the latest checkpoint, then claims the tips. By default it claims from the
`--portal` deployment only. To claim from other portals on the same rollup, list their tokens in
`--prover-payout-tokens`, and restart the relayer when the list publishes a new deployment. The
portal pays only if your prover node is set up for it:

- Set `PROVER_NODE_PROOF_SUBMISSION_TARGET_ADDRESS` to the `firstProverProofSubmitter` address of
  your deployment in the releases list.
- Set `PROVER_ID` on the prover node to the relayer signer's address. Unset, the prover ID is the
  address of the prover node's publisher key.
- If your prover node's admin API needs an API key, set `OXIDE_RELAYER_PROVER_NODE_API_KEY` on the
  relayer.

## Deployments and payout tokens

`--portal` picks a deployment from the releases list, and with it the rollup the relayer serves.
With `l1-operations`, the relayer also serves every other deployment in the list on that rollup.

- `--exclude-portals` takes a comma-separated list of portals not to serve.
- `--l1-operations-payout-tokens` limits the payout tokens the relayer accepts, comma-separated. A
  deployment whose token is not in the list gets no worker. List only tokens worth one USD, or
  ERC-4626 shares of one: the relayer prices gas with the Chainlink ETH/USD feed and counts one
  whole token as one USD.

Both rules apply to the `--portal` deployment too. If you exclude it, `fpc-funding` and
`epoch-proofs` still run for it.

## How transactions are submitted

- **Ethereum mainnet.** The relayer submits through Flashbots Protect. Protect drops reverting
  transactions and keeps them out of the public mempool. `--flashbots-block-range` (default `5`)
  sets the Protect drop window.
- **Sepolia.** The relayer submits to the public mempool through your RPC URL, so that RPC must
  accept transactions. A transaction that is included and then reverts still costs gas.
  `--flashbots-block-range` only sets the local expiry; expiring does not cancel a transaction or
  free its nonce.

## Run on staging

Staging is Sepolia plus Aztec v6. The current deployment is `dep-v6`, with two bridges: `OXTST`
(portal `0x1e0CdF24D1a3668EB2e1d066D8a8C9d527d44Def`) and `OXSUSDS` (portal
`0xd4a284652f5bB2D3884cc3dE2fd2D328BcCbaEd0`). Pin either one; the relayer serves both.

```bash
docker pull azteclabs/oxide-relayer:3

docker run --rm -it \
  --name oxide-relayer-staging \
  -v relayer-data:/data \
  -e L1_PRIVATE_KEY=0x<64-hex-character-private-key> \
  -e READ_L1_RPC_URL=https://<your-sepolia-rpc> \
  -e AZTEC_NODE_URL=https://<your-aztec-node-url> \
  -e AZTEC_NODE_API_KEY=<your-aztec-node-api-key> \
  azteclabs/oxide-relayer:3 \
  run \
  --deployment-env-manifest https://v6-stg.staging.oxide.zk.money/v6/v6-staging/releases.json \
  --portal 0x1e0CdF24D1a3668EB2e1d066D8a8C9d527d44Def \
  --signer env \
  --modes l1-operations,fpc-funding
```

## Run on production

Production is Ethereum mainnet plus Aztec v6. The current deployment is `dep-v6`, with two bridges:
`OXDAI` (portal `0xCB99C58Fe81Ae6b2cB4835e46F7b703745879042`) and `OXSUSDS` (portal
`0x2EbFEE284bABf94869FAC44BC85eDb3C34e536D8`). Pin either one; the relayer serves both. The
releases list is `https://v6-prod.oxide.zk.money/v6/v6-prod/releases.json`.

**Funds at risk.** Mainnet Oxide is still in development, and its software, contracts and config
can change without notice. A relayer can lose real ETH on gas, and any other funds you expose. Use
only funds you can afford to lose.

This example uses a keystore signer; the Signer section below says why.

```bash
docker pull azteclabs/oxide-relayer:3

docker run -d \
  --name oxide-relayer-production \
  --restart unless-stopped \
  -v relayer-data:/data \
  -v /host/path/keystore.json:/run/secrets/relayer-keystore.json:ro \
  -v /host/path/keystore-password:/run/secrets/relayer-keystore-password:ro \
  -e READ_L1_RPC_URL=https://<your-ethereum-mainnet-rpc> \
  -e AZTEC_NODE_URL=https://<your-aztec-node-url> \
  -e AZTEC_NODE_API_KEY=<your-aztec-node-api-key> \
  azteclabs/oxide-relayer:3 \
  run \
  --deployment-env-manifest https://v6-prod.oxide.zk.money/v6/v6-prod/releases.json \
  --portal 0xCB99C58Fe81Ae6b2cB4835e46F7b703745879042 \
  --signer keystore \
  --keystore /run/secrets/relayer-keystore.json \
  --keystore-password-file /run/secrets/relayer-keystore-password \
  --modes l1-operations,fpc-funding
```

The Aztec mainnet RPC requires an API key, set with `AZTEC_NODE_API_KEY`. If you do not have one,
ask the Oxide team, or run your own Aztec node.

## Signer

**`--signer env`** reads the raw key from `L1_PRIVATE_KEY` (or the variable named by
`--private-key-env`). Use it only on staging and for short-lived tests.

**`--signer keystore`** reads an Ethereum V3 JSON keystore. Use it for anything longer-lived, and
always on production. Give the password in a file with `--keystore-password-file`; a Docker run
with no terminal cannot prompt for it:

```bash
docker run --rm \
  -v relayer-data:/data \
  -v /host/path/keystore.json:/run/secrets/relayer-keystore.json:ro \
  -v /host/path/keystore-password:/run/secrets/relayer-keystore-password:ro \
  <pinned-image> \
  run \
  <network-options> \
  --signer keystore \
  --keystore /run/secrets/relayer-keystore.json \
  --keystore-password-file /run/secrets/relayer-keystore-password
```

Never pass a secret as a command-line flag: other processes on the host can read the command line.
Use a mounted file, or `--env-file`, which keeps the value out of the `docker run` line too.

For production, use `azteclabs/oxide-relayer:3`, which moves to each 3.x release. To fix the exact
artifact, pin by digest; each [release](https://github.com/aztec-labs-eng/oxide/releases?q=relayer)
lists its digest. Do not use `latest`: it also moves to the next major version.

## Submission policy

Before it submits anything, the relayer simulates the transaction with `eth_simulateV1` and sets
the gas limit to 1.5 times the simulated gas. An L1 operation goes ahead only if its payout covers
that gas at the transaction's max fee.

The priority fee is the RPC's `eth_maxPriorityFeePerGas` estimate. For L1 operations it is capped
at 0.1 gwei, because the subsidies pay gas at no more than the base fee plus that tip.

**`--l1-max-fee-per-gas-gwei`** caps the gas price. When a transaction's max fee is above the cap,
the relayer defers the L1 operation, the FPC funding call or the prover claim batch instead of
sending it. There is no cap by default.

A deferred L1 operation is checked again after `--l1-operations-retry-backoff-ms`. The backoff
doubles after each reverting simulation, up to 15 minutes, and the relayer drops the operation
after `--l1-operations-max-pending-age-seconds` (default two weeks).

**`--allow-unprofitable`** turns the profit checks off for `l1-operations` and `fpc-funding`. It
does not affect epoch proofs. It is fine on staging with test ETH. On mainnet it can spend real ETH
on gas that no reward pays back, so set a gas cap with it: nothing else then limits the gas price.

For epoch proofs, set `--early-proof-proving-cost-per-checkpoint` to your off-chain proving cost.
It and `--early-proof-min-profit` are USD amounts scaled by 10^18, and
`--early-proof-min-profit-margin-bps` is in basis points of the reward. All three default to `0`.

## Dry run and emergency stop

Add `--disable-submission`, or set `DISABLE_SUBMISSION=1`, and the relayer broadcasts nothing.
`l1-operations` and `fpc-funding` still run every check and simulation, then carry on as if the
transaction was mined, so the logs and metrics show what the relayer would have done. The gas cost
they report is the most each transaction could cost: its gas limit at `maxFeePerGas`. With no
signer key configured, the relayer uses a random key that never signs. `epoch-proofs` cannot run
this way: with it enabled, the relayer does not start.

## Address screening

`l1-operations` always screens the target, the payout token, and every address in the simulation
logs against the OFAC SDN list. A match blocks that operation permanently.

That is narrower than what the wallet does. The wallet screens addresses through Predicate before a
deposit or a withdrawal; see [Limits](/docs/limits). The examples above configure only the OFAC
check, so a relayer run that way does not apply the wallet's policy. To apply it, set
`--predicate-api-key` (or `OXIDE_RELAYER_PREDICATE_API_KEY`), `--predicate-verification-hash` and
`--predicate-chain`. With all three set, Predicate screening runs in addition to the OFAC check.

## Check your configuration

`run --help` lists every option with its environment variable and its default. If the environment
sets a value, help shows that as the default. The keystore password and the Predicate API key show
as `<redacted>`, and RPC URLs show only their origin, because providers put API keys in the path:

```bash
docker run --rm --env-file relayer.env azteclabs/oxide-relayer:3 run --help
```

At startup the relayer logs its version, then `Starting relayer` with the resolved configuration,
redacted the same way. For each deployment it serves, it then logs
`deployment worker started label=<label> portal=<portal>`. A deployment that gets no worker is
logged with the reason `excluded` or `payout-token`.

## Troubleshooting

- **`missing required config`.** Check `--deployment-env-manifest`, `--portal`, the Ethereum RPC
  (`--read-l1-rpc` or `READ_L1_RPC_URL`) and the Aztec node (`--aztec-node` or `AZTEC_NODE_URL`).
- **`unknown option`.** Check the option against `run --help` or the reference below.
- **`no deployment with portal`.** Pick a portal address from the releases list. The error lists
  the available deployments.
- **`node reports rollup version …, but the pinned entry … is on …`.** Your Aztec node is on a
  different rollup from the portal. Use the Aztec v6 node for your environment.
- **Manifest validation error.** Use the releases list for your environment, given above.
- **`Not watching a deployment`.** The relayer cannot read that deployment in the list, so it does
  not relay for it.
- **A deployment gets no worker.** The log gives the reason. `excluded` means its portal is in
  `--exclude-portals`; `payout-token` means its token is not in `--l1-operations-payout-tokens`.
- **`eth_simulateV1` error at startup.** Use an Ethereum RPC that supports it, with validation.
- **`keystore signer requires --keystore-password-file`.** Mount a password file; Docker cannot
  prompt.
- **`epoch-proofs mode cannot run with --disable-submission`.** Remove `epoch-proofs` from
  `--modes`, or turn submission back on.
- **Work deferred as `unprofitable`.** Expected under the default policy. On staging you can use
  `--allow-unprofitable`; on mainnet that flag can spend real ETH on work that does not pay.

## Configuration reference

Every flag has an environment variable, and a flag overrides its variable. `run --help` prints the
same list.

### Deployment and endpoints

| Flag | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `--deployment-env-manifest` | `OXIDE_DEPLOYMENT_ENV_MANIFEST_URL` | | Releases list URL. |
| `--portal` | `OXIDE_PORTAL` | | Portal of the deployment to run. |
| `--exclude-portals` | `OXIDE_RELAYER_EXCLUDE_PORTALS` | | Comma-separated portals that get no `l1-operations` worker. |
| `--read-l1-rpc` | `READ_L1_RPC_URL` (fallback `L1_RPC_URL`, `ETHEREUM_HOST`) | | Ethereum read RPC. `l1-operations` needs `eth_simulateV1`; Sepolia also submits here. Must not be Protect. |
| `--aztec-node` | `AZTEC_NODE_URL` (fallback `OXIDE_AZTEC_NODE_URL`) | | Aztec node URL. |
| No flag | `AZTEC_NODE_API_KEY` (fallback `OXIDE_AZTEC_NODE_API_KEY`) | | Aztec node API key. Required for the Aztec mainnet RPC. Secret. |

### Modes

| Flag | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `--modes` | `OXIDE_RELAYER_MODES` | `l1-operations` | Comma-separated modes. |

### Signer

| Flag | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `--signer` | `OXIDE_RELAYER_SIGNER` | `env` if the private key variable is set, otherwise `keystore` | Signer backend: `env` or `keystore`. |
| `--private-key-env` | `OXIDE_RELAYER_PRIVATE_KEY_ENV` | `L1_PRIVATE_KEY` | Variable holding the raw Ethereum private key. |
| `--keystore` | `OXIDE_RELAYER_KEYSTORE` | | JSON keystore path. |
| `--keystore-password` | `OXIDE_RELAYER_KEYSTORE_PASSWORD` | | JSON keystore password. Secret. |
| `--keystore-password-file` | `OXIDE_RELAYER_KEYSTORE_PASSWORD_FILE` | | File containing the keystore password. |
| No flag | `L1_PRIVATE_KEY` | | Raw private key for `--signer env`, unless `--private-key-env` names another variable. Secret. |

### State

| Flag | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `--state` | `OXIDE_RELAYER_STATE_PATH` | `/data/oxide-relayer-{portal}.sqlite3` | SQLite state path. `{portal}` expands to each worker's portal; keep it when the relayer can serve more than one deployment. |

### L1 operations

| Flag | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `--l1-operations-payout-tokens` | `OXIDE_RELAYER_L1_OPERATIONS_PAYOUT_TOKENS` | The served deployments' tokens, and the tokens their deposit sweeps pay out in | Comma-separated 18-decimal USD tokens that L1 operations can pay out in. |
| `--l1-operations-max-pending-age-seconds` | `OXIDE_RELAYER_L1_OPERATIONS_MAX_PENDING_AGE_SECONDS` | `1209600` (two weeks) | Age after which a deferred L1 operation is dropped, whatever the reason it was deferred. |

### Submission policy

| Flag | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `--disable-submission` | `DISABLE_SUBMISSION` | `false` | Run every check but send nothing, and carry on as if each transaction was mined. |
| `--allow-unprofitable` | `OXIDE_RELAYER_ALLOW_UNPROFITABLE` | `false` | Submit L1 operations and FPC funding even when unprofitable. Does not apply to epoch proofs. |
| `--flashbots-block-range` | `OXIDE_RELAYER_FLASHBOTS_BLOCK_RANGE` | `5` | Protect drop window on mainnet, and the local expiry on every chain. |
| `--l1-max-fee-per-gas-gwei` | `OXIDE_RELAYER_L1_MAX_FEE_PER_GAS_GWEI` | No cap | Cap on the max fee per gas. A transaction above it is deferred, not sent. |

### Screening

| Flag | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `--sdn-url` | `OXIDE_RELAYER_SDN_URL` | `https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.XML` | OFAC SDN list that `l1-operations` screens against. |
| `--predicate-api-key` | `OXIDE_RELAYER_PREDICATE_API_KEY` | | Predicate API key. With the hash and chain, adds Predicate screening to the OFAC check. Secret. |
| `--predicate-verification-hash` | `OXIDE_RELAYER_PREDICATE_VERIFICATION_HASH` | | Predicate managed policy id, sent as `verification_hash`. |
| `--predicate-chain` | `OXIDE_RELAYER_PREDICATE_CHAIN` | | Predicate chain name, e.g. `ethereum-mainnet`. |

### Epoch proofs

| Flag | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `--prover-node-url` | `OXIDE_RELAYER_PROVER_NODE_URL` | | Prover node RPC used to request early epoch proofs. Required by `epoch-proofs`. |
| No flag | `OXIDE_RELAYER_PROVER_NODE_API_KEY` | | API key for the prover node's admin API. Secret. |
| `--prover-payout-tokens` | `OXIDE_RELAYER_PROVER_PAYOUT_TOKENS` | The `--portal` deployment's token only | Comma-separated tokens the prover accepts tips in. It collects from every deployment on the rollup whose portal pays in one of them. |
| `--early-proof-min-profit` | `OXIDE_RELAYER_EARLY_PROOF_MIN_PROFIT` | `0` | Minimum partial-epoch proof profit, USD scaled by 10^18. |
| `--early-proof-min-profit-margin-bps` | `OXIDE_RELAYER_EARLY_PROOF_MIN_PROFIT_MARGIN_BPS` | `0` | Minimum profit margin, in basis points of the reward. |
| `--early-proof-proving-cost-per-checkpoint` | `OXIDE_RELAYER_EARLY_PROOF_PROVING_COST_PER_CHECKPOINT` | `0` | Off-chain proving cost per checkpoint, USD scaled by 10^18. |

### Advanced tuning

The defaults suit most operators. Change these only to reduce RPC load or to debug.

| Flag | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `--l1-operations-poll-interval-ms` | `OXIDE_RELAYER_L1_OPERATIONS_POLL_INTERVAL_MS` | `10000` | Interval between L1 operation poll cycles. |
| `--fpc-funding-poll-interval-ms` | `OXIDE_RELAYER_FPC_FUNDING_POLL_INTERVAL_MS` | `60000` | Interval between FPC funder bounty checks. |
| `--l1-operations-retry-backoff-ms` | `OXIDE_RELAYER_L1_OPERATIONS_RETRY_BACKOFF_MS` | `30000` | Backoff before re-checking a deferred L1 operation. Doubles after each reverting simulation, up to 15 minutes. |
| `--log-scan-window` | `OXIDE_RELAYER_LOG_SCAN_WINDOW` | `1000` | Blocks per `eth_getLogs` call in the balance watcher's transfer scan. |
