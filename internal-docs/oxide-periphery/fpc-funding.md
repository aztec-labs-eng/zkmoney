# FPC Funding

A Fee Paying Contract (FPC) pays the fee juice of L2 operations, so a user who holds only portal tokens can transact. The same FPC sponsors the L1 calls that aztec-relay's relayers run for its users, and pays for them from its relay balance, which the `RelayVault` holds. Protocol fees supply the AZTEC for both, and a person moves it there with the calls in [Upkeep](#upkeep).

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

The `FeePool` pays each of its spenders up to the spender's rate cap. The `FPCFunderFeePool` is a spender. Each call bridges all that it can pull, if that is at least a minimum amount. The spender's `amountPerPeriod` must be at least the funder's minimum, and its `idleTimeout` must give the pool time to collect that minimum. The funder pays its caller no bounty.

The `RelayFunderFeePool` is a spender too, with terms of its own. Each call deposits all that it can pull into aztec-relay's `RelayVault`, as the relay balance of the ClaimFPC, if that is at least the funder's minimum. The vault pays relayers from that balance for the L1 calls that the ClaimFPC sponsors. Like the FPC funder, it pays its caller no bounty.

The pool keeps a spender's `reserve` from the spenders appended after it: a spender pulls only from the balance above the reserves of the spenders that were live when the owner appended it. A run that appends both funders appends the FPC funder first, so the relay funder pulls only from the balance above the FPC funder's reserve, and `check_root_plan` refuses a plan with another order. A funder that a later run appends stands behind the reserve of every funder that the pool lists then.

The reserve of an expired spender still counts until the pool drops the spender, which the next `append`, `release` or `renounce` does. Anyone can call `release` for a spender that is past its `activeUntil`.

Each funder is pinned to one rollup version. When that rollup is no longer canonical, the funder stops, and anyone can remove it from the pool.

## Upkeep

No service makes these calls, so a person does. Anyone can send each of them.

| Call | When | What it does |
| --- | --- | --- |
| `depositAsFeeJuice()` on the `FPCFunderFeePool` | At least once in each `period`, while `fundableBalance()` is not 0 | Bridges fee juice to the ClaimFPC. A wallet claims it on L2 once the FPC's fee juice is low ([Claiming on L2](#claiming-on-l2)). |
| `depositAsRelayBalance()` on the `RelayFunderFeePool` | The same | Deposits in the `RelayVault` for the ClaimFPC. It needs a `credit`. |
| `pushRemainder(app)` on the `RelayVault`, with the ClaimFPC's L2 address | When `remainders(app)` is more than 1 wei | Credits the unused part of the settled requests back to the ClaimFPC's relay balance. The AZTEC stays in the vault. It needs a `credit`. |
| `refund(request, witness)` on the `RelayVault` | One day after the last deadline of a request that no relayer ran | Adds the request's cost to the remainder. The l1-observer logs the fields of each expired request (`relay_request_expired`), because the node drops them once the request's tx is finalized. |
| `credit(app, amount, messageIndex)` on the `RelayLedger`, on L2 | After a deposit or a push, with the values of its `Credited` event | Adds the amount to the ClaimFPC's relay balance. |

The pool's allowance for a funder never holds more than one `amountPerPeriod`, so a period without a call loses that period's share. Anyone can remove a funder that nobody calls for its `idleTimeout`.

The ledger takes a request's whole cost when a wallet asks for it, and only a claim or a `refund` frees the part that no relayer earned. So the relay balance has to cover every request that is open at once. A sign-up asks before the user has paid, and one that no relayer runs holds up to the registration rail's whole allowance, 1,000 AZTEC, until its `refund`. While the balance is below a request's cost, the ClaimFPC refuses that request for every user.

## Deployment

The deployer's `fees` unit deploys the `FeePool`, its `FPCFunderFeePool` and `RelayFunderFeePool`, and the fee converter: a Uniswap TJAR jar and its `ExchangeReleaser`, which the factory creates, and the `TokenJarThresholdSetter` that opens the jar at the ETH/USD price. Its seed, `seeds/<environment>/fees/<id>.json`, holds the `claimFpc` inputs of the ClaimFPC that the funders fund (its class ID, its salt, the domain owner's public key, the NamePortal's L2 recipient and the migration deadline, as the bridge's `claim-fpcs` seed gives them), the fee asset, the spender terms of each funder and the converter. The FPC's L2 address commits to its config, which also names five contracts of the root and the ledger of the relay seed ([below](#the-claimfpcs-address)). The fees read no bridge. Every run selects exactly one fees ID, as it does a channel and accounts. The deploy workflow's `fees_id` defaults to `fee-<unit_tag>`, and a run fails without that seed. The local root deploys fees too, with a stand-in for the TJAR factory (`MockTokenJarFactory`) and its local ETH/USD feed.

`pool` holds the terms of the FPC funder and `relayPool` those of the relay funder. Both have the same fields, in wei of the fee asset and in seconds:

| Field | Meaning |
| --- | --- |
| `minFundableBalance` | The least that one call of the funder moves. A call that can pull less reverts. |
| `amountPerPeriod`, `period` | The rate cap: an allowance of `amountPerPeriod`, full when the funder is appended, that refills at `amountPerPeriod` in each `period`. It must be at least the minimum, and at least one wei for each second of the period. |
| `idleTimeout` | Anyone can remove a funder that has not pulled for this long. |
| `activeUntil` | The Unix time after which the funder can pull no more and anyone can remove it. The pool's owner cannot remove it earlier. A run fails once it has passed. |
| `reserve` | The pool balance that spenders appended after this one cannot pull. |

A person chooses each term, so a seed can lack terms, and it can lack `relayPool`. A run that selects such a seed stops with an error that names the missing terms and the seed file.

### The ClaimFPC's address

The ClaimFPC has no setup call: the hash of its config is in its address. The config names the `NameRegistry` (in the domain that NameClaims are signed for), the account factory and its implementation, the `NamePortal`, the registration SIPA factory, the `RelayLedger` and the terms of the rails. The rails are constants in `packages/sdk/src/feePaymentMethod/claimFpc/claimFpcDeployConfig.ts`, and `planClaimFpc` there gives the periphery deploy and the L2 contracts deploy the same config and address.

No contract in the config depends on a funder. So `prepare_root_bindings` first resolves the root to learn their addresses, `prepare_root_inputs` derives the ClaimFPC's address from them for the funders of the fees and of each bridge, and a run whose root would deploy one of them elsewhere stops. The L2 deploy derives the address again and stops if its ClaimFPC is not the one that the funders pay.

So a run derives another ClaimFPC, and deploys funders for it, whenever one of those contracts, a rail's terms, the class or the seed changes. The L2 contracts deploy has to follow each such run.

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

The funders of a fees ID are a list that only grows, because the pool's owner cannot change or remove a listed spender. A funder's address comes from its code, the ClaimFPC, the pool and the funder's minimum, and a relay funder's from the vault too. A run with other funder code, with [another ClaimFPC](#the-claimfpcs-address) or another minimum, or with a relay seed that names another vault, therefore deploys another funder, and the owner appends it with the terms of the seed. Fees that have only an FPC funder gain their relay funder the same way. The funders that the pool lists stay as they are: each keeps its terms and its reserve until it expires.

A run whose seed gives a listed funder other terms stops when it prepares the root, before the root deploys anything. To fund the same ClaimFPC on other terms, change the funder's minimum too, so that the run deploys another funder. Until the earlier funder expires, both pull for that ClaimFPC, each up to its own rate cap.

The fees record lists every funder that the owner appended, in the order of the appends, each with the ClaimFPC that it funds and its terms (`funders`). Its `contracts`, `seed` and `relay` describe the latest FPC funder and the latest relay funder. The first FPC funder of an ID is part of the record's anchor, with the jar, so a forwarding table that pays the jar keeps its pin when a revision appends funders. The relay seed can name another `OxideWithdrawer`, which a revision records; the vault fixes its executor and its ledger.

The nightly plan derives the fees ID from the ClaimFPC's seed, the relay vault and the terms other than the minimums ([nightly-dev.md](./nightly-dev.md#how-the-plan-chooses-the-ids)), because it runs before the contracts in the ClaimFPC's config have addresses. A nightly environment therefore gets fees with a pool of their own when one of those changes, and its pool gains funders for another minimum, or when a contract in the ClaimFPC's config moves.

The deployment's manifest entry lists the fees under `fees`: the L2 address of the ClaimFPC that the latest funders fund (`fpcBeneficiary`), the fee asset, and the addresses of the pool, the latest FPC funder, the jar, the releaser and the setter. The composer requires a bridge of the deployment with that FPC.

An app entry also names the relay deployment of its fees at its top level: `relayLedger`, `relayVault`, `relayExecutor` and `oxideWithdrawer` from the relay seed, and `relayFunder`, the latest `RelayFunderFeePool`. The composer composes no app without fees or with fees that have no relay funder, and it reads the relay contracts and the ledger on the chain again before it publishes. `publish_deployment_manifest` refuses a stored entry that lacks one of the five fields, because the wallet refuses such an entry on mainnet.

## Claiming on L2

The deposit uses the public constant secret, so anyone can claim it on L2, and the claim can only credit the FPC. The FPC address is counterfactual, and the deploy derives it from the root's contracts and the fees seed, whose `claimFpc` matches the funded bridge's ClaimFPC seed (`packages/tooling/l1-deployer/environments/deployments/seeds/<environment>/claim-fpcs/`). Both funders bind the address. A ClaimFPC of another class or config has another address, so the next run deploys a funder of each kind for it and appends them to the pool of the fees ID. The funder of the earlier FPC stays listed and can pay that FPC until its `activeUntil`: until then, anyone can make it bridge the pool's balance to the earlier FPC, up to its rate cap.
