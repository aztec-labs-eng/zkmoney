# How to run a relayer

A relayer sends the Ethereum transactions that users do not want to send themselves, so a user needs
no ETH. It finishes deposits to stealth addresses, finalizes withdrawals and claims prover tips.

The relayer and stealth deposits are zk.money periphery. They are not part of the Oxide protocol.
Their code is in the zk.money repository: the relayer in `packages/backend/oxide-relayer`, and the
deposit addresses, resolver and executors with the zk.money contracts. The relayer image is
published as [`azteclabs/oxide-relayer`](https://hub.docker.com/r/azteclabs/oxide-relayer). External
operators run it.

A relayer has no special role. It reads public L2 data and public contracts, and calls an enclave as
any user can. Each transaction that it sends would also succeed from a user. It cannot change a
recipient, an amount or a committed tip: the portal checks the message, and the executor reads the
user payload that the message commits to. If no relayer acts, the user can finish the operation.

## L1 operations

Users publish work for relayers as **L1 operations** on the `Broadcaster` contract on Aztec. An
operation is a `target` contract, its `calldata`, a `payoutToken` and a condition:

| Condition         | The operation is ready when                                           |
| ----------------- | --------------------------------------------------------------------- |
| `Immediate`       | The relayer finds it                                                  |
| `Balance`         | An address holds a token, for example a funded deposit address        |
| `MessageInOutbox` | The L2 to L1 message of the broadcasting transaction is in the outbox |

The `Broadcaster` emits only a small public log. The relayer then reads the operation from the
broadcasting transaction, which the node keeps only until the transaction is finalized. A relayer
must therefore watch the pending L2 chain. No relayer can read an operation after that window. The
user can still finish the operation without a relayer.

For each ready operation the relayer:

1. Simulates the call with `eth_simulateV1` to find the payout and the gas.
2. Screens the addresses that the operation and its token transfers touch against the OFAC SDN list,
   and optionally against Predicate. It drops an operation that matches.
3. Sends the call through the `OperationExecutor`, which sends the whole payout to the relayer and
   reverts if the payout does not cover the gas.

On mainnet the relayer sends through Flashbots Protect, so a transaction that would revert is not
included and costs nothing.

```text
Deposits:     recipient wallet --(Balance condition met)--> relayer --(deploy + sweep)-->
              deposit address --(deposit())--> OxidePortal

Withdrawals:  wallet --(MessageInOutbox condition met)--> relayer --(finalization request)-->
              enclave (L1 co-signature) --(withdraw())--> OxidePortal pays the executor
```

## Deposits

A zk.money name such as `alice.zk.money` resolves through ENS and CCIP-Read to a fresh,
counterfactual L1 address: a SIPA (segregated incoming payment address). The resolver's gateway
returns the address with a proof, and the L1 resolver contract checks the proof before it returns
the address. Nothing on L1 links the address to the Aztec recipient. The sender makes a normal
ERC-20 transfer to it.

1. The recipient's wallet derives the same addresses and checks them for funds. When one holds a
   token, the wallet broadcasts a sweep operation with a `Balance` condition.
2. A relayer runs the sweep. One call deploys the SIPA contract if needed and sweeps its balance
   into `OxidePortal.deposit`.
3. The wallet finds the sweep, waits for the L1 to L2 message, and runs `store_deposit`.

A deposit subsidy contract adds to the relayer's payout so that small sweeps still clear when gas is
expensive. If no relayer sweeps the address, the recipient can sweep it or recover the tokens to an
L1 address.

## Withdrawals

A wallet that wants a relayer to finalize a withdrawal broadcasts a finalization request in the
initiation transaction, with the `MessageInOutbox` condition. The request holds the withdrawal
fields, the enclave's initiation signature and the user payload. The relayer:

1. Rebuilds the withdrawal message hash from the request and drops the request if the initiation
   transaction did not sign and send that message.
2. Waits until the message is in the outbox of a proven checkpoint.
3. Gets the outbox witness and the enclave's finalization signature over that checkpoint's archive.
4. Calls `withdraw` on the portal, or on a withdrawal subsidy that forwards the call to the portal.

The relayer's tip is in the user payload. The executor pays it to the address that the relayer names
in the relayer payload. A withdrawal subsidy can add to it.

## Prover tips and early proofs

A withdrawal can finalize only when a proof covers its checkpoint. A relayer that runs next to an
Aztec prover node can ask the node for a partial epoch proof when the waiting prover tips, plus any
`ProverSubsidy`, pay for it. The node submits the proof through the bridge's
`FirstProverProofSubmitter`, which rejects a partial proof whose checkpoints are already proven. The
rollup records the first prover of each checkpoint, and `claimProverTips` on each portal pays the
tips to that address.

## After a freeze

The user builds each refund proof on their own device, from their own keys. A relayer can submit the
finished refund request. It never gets the raw witnesses.

## Races

All relayer work is permissionless, so relayers race. The protocol makes this safe:

- A withdrawal finalizes once (`withdrawalId` replay protection), and a deposit address sweeps only
  what it holds.
- The `OperationExecutor` reverts when the payout does not cover the gas, and Flashbots Protect does
  not include a reverting transaction.

A relayer that loses a race loses nothing.

## Run a relayer

The relayer is one long-running process. It needs an L1 RPC, an Aztec node, a funded L1 key and the
public deployment manifest.

The image is published on Docker Hub as
[`azteclabs/oxide-relayer`](https://hub.docker.com/r/azteclabs/oxide-relayer) with semantic
versions. A major version changes flags, environment variables or the state database, or drops a
live deployment. A minor version adds a deployment, a protocol version or a feature. Each GitHub
release of the relayer lists the manifest entries that it serves.

### Requirements

|            |                                                                                                            |
| ---------- | ---------------------------------------------------------------------------------------------------------- |
| L1 RPC     | An Ethereum RPC that answers `eth_simulateV1` with validation on. The relayer checks this at startup.      |
| Aztec node | A node of the rollup of the portal that you pin. The relayer checks the rollup version at startup.         |
| L1 signer  | An EOA with ETH for gas. Give each relayer its own key.                                                    |
| Storage    | A durable directory for the SQLite state, mounted at `/data`                                               |
| Network    | The enclave of each served deployment, the Chainlink ETH/USD feed and the sanctions list must be reachable |

### The deployment manifest

The relayer reads `v<major>/<environment>/releases.json`, the list of published deployments. For
mainnet this is `https://v6-prod.oxide.zk.money/v6/v6-prod/releases.json`. Each deployment lists its
bridges, one for each portal.

`--portal` pins one bridge. Its rollup version selects the L2 that the process serves. The relayer
then starts one worker for each bridge on that L2, with its own SQLite file. It reads the list again
every five minutes to add workers. If the list or the pinned entry is not available at startup, the
relayer waits for it.

### Run with Docker

```bash
docker run -d --name oxide-relayer \
  -v $PWD/relayer-data:/data \
  -e OXIDE_DEPLOYMENT_ENV_MANIFEST_URL=https://v6-prod.oxide.zk.money/v6/v6-prod/releases.json \
  -e OXIDE_PORTAL=0x<portal-from-the-manifest> \
  -e READ_L1_RPC_URL=https://<ethereum-rpc> \
  -e AZTEC_NODE_URL=https://<aztec-node> \
  -e OXIDE_RELAYER_SIGNER=keystore \
  -e OXIDE_RELAYER_KEYSTORE=/data/relayer.json \
  -e OXIDE_RELAYER_KEYSTORE_PASSWORD_FILE=/data/keystore-password \
  azteclabs/oxide-relayer:<version> run
```

To try it without sending transactions, set `DISABLE_SUBMISSION=true`. The relayer then runs every
check and records each send as done, but signs and broadcasts nothing.

`docker run --rm azteclabs/oxide-relayer:<version> run --help` lists every option.

### Options

Each flag also has the environment variable shown.

| Flag and env var                                                                           | Default                                | Description                                                                        |
| ------------------------------------------------------------------------------------------ | -------------------------------------- | ---------------------------------------------------------------------------------- |
| `--deployment-env-manifest <url>`<br>`OXIDE_DEPLOYMENT_ENV_MANIFEST_URL`                   |                                        | The deployment list. An `https://` URL, a `file://` URL or a path.                 |
| `--portal <address>`<br>`OXIDE_PORTAL`                                                     |                                        | The bridge to pin                                                                  |
| `--exclude-portals <addresses>`<br>`OXIDE_RELAYER_EXCLUDE_PORTALS`                         |                                        | Bridges that get no worker                                                         |
| `--read-l1-rpc <url>`<br>`READ_L1_RPC_URL`                                                 |                                        | L1 RPC for reads and simulations                                                   |
| `--aztec-node <url>`<br>`AZTEC_NODE_URL`                                                   |                                        | Aztec node                                                                         |
| `--modes <list>`<br>`OXIDE_RELAYER_MODES`                                                  | `l1-operations`                        | Comma-separated: `l1-operations`, `fpc-funding`, `epoch-proofs`                    |
| `--signer <env\|keystore>`<br>`OXIDE_RELAYER_SIGNER`                                       |                                        | Signer backend                                                                     |
| `--private-key-env <name>`<br>`OXIDE_RELAYER_PRIVATE_KEY_ENV`                              | `L1_PRIVATE_KEY`                       | Variable that holds the raw key for `env`. Use it for development only.            |
| `--keystore <path>`<br>`OXIDE_RELAYER_KEYSTORE`                                            |                                        | JSON keystore for `keystore`                                                       |
| `--keystore-password-file <path>`<br>`OXIDE_RELAYER_KEYSTORE_PASSWORD_FILE`                |                                        | File with the keystore password                                                    |
| `--state <path>`<br>`OXIDE_RELAYER_STATE_PATH`                                             | `/data/oxide-relayer-{portal}.sqlite3` | SQLite state. `{portal}` expands to each worker's portal.                          |
| `--disable-submission`<br>`DISABLE_SUBMISSION`                                             | `false`                                | Run all checks and skip each send                                                  |
| `--l1-operations-payout-tokens <addresses>`<br>`OXIDE_RELAYER_L1_OPERATIONS_PAYOUT_TOKENS` |                                        | Tokens that you accept as payout. Bridges whose token is not listed get no worker. |
| `--l1-max-fee-per-gas-gwei <gwei>`<br>`OXIDE_RELAYER_L1_MAX_FEE_PER_GAS_GWEI`              |                                        | Defer a transaction whose fee ceiling is above this cap                            |
| `--allow-unprofitable`<br>`OXIDE_RELAYER_ALLOW_UNPROFITABLE`                               | `false`                                | Send each operation that simulates without a revert, whatever it pays              |
| `--sdn-url <url>`<br>`OXIDE_RELAYER_SDN_URL`                                               | OFAC SDN list                          | Sanctions list for screening                                                       |

`--predicate-api-key`, `--predicate-verification-hash` and `--predicate-chain` add screening through
[Predicate](https://predicate.io).

### Payout

The relayer pays gas in ETH and gets paid in the operation's `payoutToken`. It converts with the
Chainlink ETH/USD price and the token's USD value. On mainnet it prices only a fixed list of tokens
and does not relay an operation that pays in any other token. It sends an operation only when the
simulated payout covers the gas at the current base fee plus its priority fee. It caps the priority
fee at 0.1 gwei, the most that the subsidies pay for.

### Early proofs

With `--modes epoch-proofs` the relayer runs next to an Aztec prover node and starts partial epoch
proofs when the prover tips pay for them. It needs:

- `--prover-node-url` (`OXIDE_RELAYER_PROVER_NODE_URL`), and `OXIDE_RELAYER_PROVER_NODE_API_KEY` if
  the node's admin API needs a key.
- `PROVER_ID` on the prover node set to the relayer's signer address. The portal pays tips only to
  the first prover that the rollup records.
- `PROVER_NODE_PROOF_SUBMISSION_TARGET_ADDRESS` on the prover node set to the pinned bridge's
  `firstProverProofSubmitter`.

`--early-proof-min-profit`, `--early-proof-min-profit-margin-bps` and
`--early-proof-proving-cost-per-checkpoint` set its profit floor. `--prover-payout-tokens` collects
tips from more portals on the same rollup.

### Operating

Start the relayer before clients broadcast, and check that its L2 cursor moves. Follow one
transaction through discovery, simulation, screening, execution and receipt.

Watch:

- the signer's ETH balance
- discovery lag on L2
- deferred operations
- the refresh of the sanctions list

Back up the SQLite state. A restart resumes from it.
