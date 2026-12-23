# FPC Funding

A Fee Paying Contract (FPC) pays the fee juice of L2 operations, so a user who holds only portal tokens can transact. The same FPC sponsors the L1 calls that aztec-relay's relayers run for its users, and pays for them from its relay balance, which the `RelayVault` holds. Protocol fees keep the FPC and its relay balance funded, so no operator has to top them up by hand.

```mermaid
flowchart LR
  S[SIPAs] -- deposit fee --> C[Fee converter]
  W[MultiStepExecutor] -- withdrawal fee --> C
  C -- AZTEC --> P[FeePool]
  P -- AZTEC, up to the rate cap --> F[FPCFunderFeePool]
  F -- fee juice deposit --> J[Fee juice portal]
  J -. claim on L2, by anyone .-> FPC
  P -- AZTEC, up to the rate cap --> R[RelayFunderFeePool]
  R -- the FPC's relay balance --> V[RelayVault]
```

## Fees

The Oxide core does not enforce fees. Fees belong to the app level, so a user who calls the contracts directly can avoid them. Each fee is in the token of its flow.

- Deposits: a SIPA reads the fee from the `ForwardingTable` (see [l1-user-account-management.md](./l1-user-account-management.md)). The fee can be 0.
- Withdrawals: some executors charge a fixed fee, and others expect the user to set the fee (see [withdraw_and_execute.md](https://github.com/aztec-labs-eng/oxide/blob/main/engineering-design-docs/withdraw_and_execute.md)).

## Fee converter

The fee converter converts the fees in all tokens to AZTEC, the fee asset of the rollup. It has no owner and no fixed swap route, and anyone can complete a conversion. It does not sell when it does not have a recent price that it can trust.

## FeePool and funders

The `FeePool` pays each of its spenders up to the spender's rate cap. The `FPCFunderFeePool` is a spender. Each call bridges all that it can pull, if that is at least a minimum amount. The spender's `amountPerPeriod` must be at least the funder's minimum, and its `idleTimeout` must give the pool time to collect that minimum. The funder pays no bounty, because relayers are expected to call it as part of their normal work.

The `RelayFunderFeePool` is a spender too, with terms of its own. Each call deposits all that it can pull into aztec-relay's `RelayVault`, as the relay balance of the ClaimFPC, if that is at least the funder's minimum. The vault pays relayers from that balance for the L1 calls that the ClaimFPC sponsors. Like the FPC funder, it pays its caller no bounty.

The pool keeps a spender's `reserve` from the spenders appended after it: a spender pulls only from the balance above the reserves of the spenders that were live when the owner appended it. A run that appends both funders appends the FPC funder first, so the relay funder pulls only from the balance above the FPC funder's reserve, and `check_root_plan` refuses a plan with another order. A funder that a later run appends stands behind the reserve of every funder that the pool lists then.

The reserve of an expired spender still counts until the pool drops the spender, which the next `append`, `release` or `renounce` does. Anyone can call `release` for a spender that is past its `activeUntil`.

Each funder is pinned to one rollup version. When that rollup is no longer canonical, the funder stops, and anyone can remove it from the pool.

## Deployment

The deployer's `fees` unit deploys the `FeePool`, its `FPCFunderFeePool` and `RelayFunderFeePool`, and the fee converter: a Uniswap TJAR jar and its `ExchangeReleaser`, which the factory creates, and the `TokenJarThresholdSetter` that opens the jar at the ETH/USD price. Its seed, `seeds/<environment>/fees/<id>.json`, holds the `claimFpc` inputs of the ClaimFPC that the funders fund (its class ID, salt and password hash, as the bridge's `claim-fpcs` seed gives them), the fee asset, the spender terms of each funder and the converter. The deployer derives the FPC's L2 address from those inputs, so the fees read no bridge. Every run selects exactly one fees ID, as it does a channel and accounts. The deploy workflow's `fees_id` defaults to `fee-<unit_tag>`, and a run fails without that seed. The local root deploys fees too, with a stand-in for the TJAR factory (`MockTokenJarFactory`) and its local ETH/USD feed.

`pool` holds the terms of the FPC funder and `relayPool` those of the relay funder. Both have the same fields, in wei of the fee asset and in seconds:

| Field | Meaning |
| --- | --- |
| `minFundableBalance` | The least that one call of the funder moves. A call that can pull less reverts. |
| `amountPerPeriod`, `period` | The rate cap: an allowance of `amountPerPeriod`, full when the funder is appended, that refills at `amountPerPeriod` in each `period`. It must be at least the minimum, and at least one wei for each second of the period. |
| `idleTimeout` | Anyone can remove a funder that has not pulled for this long. |
| `activeUntil` | The Unix time after which the funder can pull no more and anyone can remove it. The pool's owner cannot remove it earlier. A run fails once it has passed. |
| `reserve` | The pool balance that spenders appended after this one cannot pull. |

A person chooses each term, so a seed can lack terms, and it can lack `relayPool`. A run that selects such a seed stops with an error that names the missing terms and the seed file.

### The relay deployment

aztec-relay's team deploys its contracts once for every app on a rollup, so the fees take them as an input. The relay seed, `seeds/<environment>/relays/<id>.json`, has the name of the fees seed and names that deployment:

```json
{
  "vault": { "address": "0x…", "codeHash": "0x…" },
  "executor": { "address": "0x…", "codeHash": "0x…" },
  "oxideWithdrawer": { "address": "0x…", "codeHash": "0x…" },
  "ledger": "0x…"
}
```

`vault`, `executor` and `oxideWithdrawer` are the `RelayVault`, the `RelayExecutor` and the `OxideWithdrawer` on the L1, each with the hash of its runtime code. `ledger` is the L2 address of the `RelayLedger`. A run that selects fees without a relay seed stops with an error that names the missing file.

The root declares the three contracts as externals with those code hashes, and checks that the vault's `EXECUTOR`, `LEDGER` and `ROLLUP` are the seed's executor, the seed's ledger and the rollup of the fees. The relay funder's constructor checks the vault's rollup again. `prepare_root_inputs` and the composer also read the ledger on the L2: it must be visible at the checkpointed tip, with the class that `packages/contracts/pinned/pins.json` pins for `relay_ledger_contract`, and its instance must commit to the seed's vault. The local root takes the relay seed as its `LOCAL_RELAY_JSON` argument and does not read the L2, so the ledger can deploy after it.

The `FeePool` owner, the Portal owner, also signs the factory call that creates the jar. The jar's salt comes from the fees ID, so the pool, the jar, the fee asset and the converter are fixed for the ID, and another value needs a new fees ID. The forwarding table of the run pays the jar, and so does the payload of each withdrawal, which takes the jar from the manifest's `fees`.

### The funders of a fees ID

The funders of a fees ID are a list that only grows, because the pool's owner cannot change or remove a listed spender. A funder's address comes from its code, the ClaimFPC, the pool and the funder's minimum, and a relay funder's from the vault too. A run with other funder code, with a fees seed that names another ClaimFPC or another minimum, or with a relay seed that names another vault, therefore deploys another funder, and the owner appends it with the terms of the seed. Fees that have only an FPC funder gain their relay funder the same way. The funders that the pool lists stay as they are: each keeps its terms and its reserve until it expires.

A run whose seed gives a listed funder other terms stops when it prepares the root, before the root deploys anything. To fund the same ClaimFPC on other terms, change the funder's minimum too, so that the run deploys another funder. Until the earlier funder expires, both pull for that ClaimFPC, each up to its own rate cap.

The fees record lists every funder that the owner appended, in the order of the appends, each with the ClaimFPC that it funds and its terms (`funders`). Its `contracts`, `seed` and `relay` describe the latest FPC funder and the latest relay funder. The first FPC funder of an ID is part of the record's anchor, with the jar, so a forwarding table that pays the jar keeps its pin when a revision appends funders. The relay seed can name another `OxideWithdrawer`, which a revision records; the vault fixes its executor and its ledger.

The nightly plan derives the fees ID from the ClaimFPC, the relay vault and the terms other than the minimums ([nightly-dev.md](./nightly-dev.md#how-the-plan-chooses-the-ids)). A nightly environment therefore gets fees with a pool of their own when one of those changes, and its pool gains a funder only for another minimum.

The deployment's manifest entry lists the fees under `fees`: the L2 address of the ClaimFPC that the latest funders fund (`fpcBeneficiary`), the fee asset, and the addresses of the pool, the latest FPC funder, the jar, the releaser and the setter. The composer requires a bridge of the deployment with that FPC. A relayer started with `--allow-unprofitable` calls the funder of the fees that fund its pinned bridge's FPC.

An app entry also names the relay deployment of its fees at its top level: `relayLedger`, `relayVault`, `relayExecutor` and `oxideWithdrawer` from the relay seed, and `relayFunder`, the latest `RelayFunderFeePool`. The composer composes no app without fees or with fees that have no relay funder, and it reads the relay contracts and the ledger on the chain again before it publishes. `publish_deployment_manifest` refuses a stored entry that lacks one of the five fields, because the wallet refuses such an entry on mainnet.

## Claiming on L2

The deposit uses the public constant secret, so anyone can claim it on L2, and the claim can only credit the FPC. The FPC address is counterfactual, and the deploy derives it from the fees seed, whose `claimFpc` matches the funded bridge's ClaimFPC seed (`packages/tooling/l1-deployer/environments/deployments/seeds/<environment>/claim-fpcs/`). Both funders bind the address. A ClaimFPC of another class has another address, so the run that follows the seed change deploys a funder of each kind for it and appends them to the pool of the fees ID. The funder of the earlier FPC stays listed and can pay that FPC until its `activeUntil`: until then, anyone can make it bridge the pool's balance to the earlier FPC, up to its rate cap.
