# FPC Funding

A Fee Paying Contract (FPC) pays the fee juice of L2 operations, so a user who holds only portal tokens can transact. The same FPC sponsors the L1 calls that aztec-relay's relayers run for its users, and pays for them from its relay balance, which the `RelayVault` holds. Protocol fees supply the AZTEC for both, and a person moves it there with the calls in [Upkeep](#upkeep).

```mermaid
flowchart LR
  S[SIPAs] -- deposit fee --> C[Fee converter]
  W[MultiStepExecutor] -- withdrawal fee --> C
  C -- AZTEC --> F[FeeSplitter]
  F -- fee juice deposit --> J[Fee juice portal]
  J -. claim on L2, by anyone .-> FPC
  F -- the FPC's relay balance --> V[RelayVault]
```

## Fees

The Oxide core does not enforce fees. Fees belong to the app level, so a user who calls the contracts directly can avoid them. Each fee is in the token of its flow.

- Deposits: a SIPA reads the fee from the `ForwardingTable` (see [l1-user-account-management.md](./l1-user-account-management.md)). The fee can be 0.
- Withdrawals: some executors charge a fixed fee, and others expect the user to set the fee (see [withdraw_and_execute.md](https://github.com/aztec-labs-eng/oxide/blob/main/engineering-design-docs/withdraw_and_execute.md)).

## Fee converter

The fee converter converts the fees in all tokens to AZTEC, the fee asset of the rollup. It has no owner and no fixed swap route, and anyone can complete a conversion. It does not sell when it does not have a recent price that it can trust.

## FeeSplitter

The `FeeSplitter` receives the AZTEC of the fee converter. Its `split()` moves all that it holds: `RELAY_BPS` of it, in basis points, to aztec-relay's `RelayVault` as the relay balance of the ClaimFPC, and the rest to the fee juice portal for the same FPC. The vault pays relayers from that balance for the L1 calls that the ClaimFPC sponsors.

The FeeSplitter has no owner, and its FPC, its vault and its ratio are immutable, so nobody can redirect the AZTEC that reaches it. It pays its caller no bounty. Neither deposit can be withdrawn, so do not send it more AZTEC than the ClaimFPC should have at once.

## Upkeep

No service makes these calls, so a person does. Anyone can send each of them.

| Call | When | What it does |
| --- | --- | --- |
| `split()` on the `FeeSplitter` | When it holds AZTEC | Bridges fee juice to the ClaimFPC, which a wallet claims on L2 once the FPC's fee juice is low ([Claiming on L2](#claiming-on-l2)), and deposits in the `RelayVault`, which needs a `credit`. |
| `pushRemainder(app)` on the `RelayVault`, with the ClaimFPC's L2 address | When `remainders(app)` is more than 1 wei | Credits the unused part of the settled requests back to the ClaimFPC's relay balance. The AZTEC stays in the vault. It needs a `credit`. |
| `refund(request, witness)` on the `RelayVault` | After the last deadline of a request that no relayer ran, once the request is proven | Adds the request's cost to the remainder. The l1-observer logs the fields of each expired request (`relay_request_expired`), because the node drops them once the request's tx is finalized. |
| `credit(app, amount, messageIndex)` on the `RelayLedger`, on L2 | After a deposit or a push, with the values of its `Credited` event | Adds the amount to the ClaimFPC's relay balance. |

The ledger takes a request's whole cost when a wallet asks for it, and only a claim or a `refund` frees the part that no relayer earned. So the relay balance has to cover every request that is open at once. While it is below a request's cost, the ClaimFPC refuses that request for every user.

The registration rail has limits against Sybil attacks. A sign-up gets its allowance before it has paid: it needs only a `NameClaim`, which costs nothing, and the ClaimFPC cannot tell whether a deposit will be there to sweep. So one person could sign up from many fresh addresses and request a sweep from each that never runs. The account-service limits how many names one IP address can claim, which only slows down an attacker who has many. Each fake sign-up holds up to the rail's whole allowance, 1,000 AZTEC, until its `refund`. Without a limit, about a hundred of them would lock up a relay balance of 100,000 AZTEC, and then no user could withdraw. Two terms of the rail contain this:

- **`minRelayBalance`, 30,000 AZTEC.** The ClaimFPC refuses a sign-up's request that would leave less than this, so fake sign-ups, however many, cannot use up what the other rails need. The floor covers one upgrade's whole allowance, 12,000 AZTEC, and about 13 days of the other requests at 1,400 AZTEC a day.
- **`maxRelayLifetime`, six hours.** A fake sign-up's request can be refunded the same day, so it does not hold its AZTEC for long. A shorter lifetime would let a rise in L1 gas outlast an honest sign-up's request, whose cost never returns to its allowance.

An honest sign-up has the same allowance for its retries, so the wallet requests one sweep of its address at a time, only once that sweep runs on L1, and asks again only when the request expires.

At the floor, sponsored sign-ups wait and the other users notice nothing. A user can still sweep their own deposit from an L1 wallet. Send the refunds, or top the balance up, to let the sponsored ones through. The top-up fills the floor first, so a new ClaimFPC sponsors no sweep of a sign-up until its relay balance is more than 30,000 AZTEC. Both terms are part of the ClaimFPC's address, so another value needs another ClaimFPC.

## Deployment

The deployer's `fees` unit deploys the `FeeSplitter` and the fee converter: a Uniswap TJAR jar and its `ExchangeReleaser`, which the factory creates, and the `TokenJarThresholdSetter` that opens the jar at the ETH/USD price. Its seed, `seeds/<environment>/fees/<id>.json`, holds the `claimFpc` inputs of the ClaimFPC that the FeeSplitter funds (its class ID, its salt, the domain owner's public key, the NamePortal's L2 recipient and the migration deadline, as the bridge's `claim-fpcs` seed gives them), the fee asset, the ratio (`relayBps`) and the converter. The FPC's L2 address commits to its config, which also names five contracts of the root and the ledger of the relay seed ([below](#the-claimfpcs-address)). The fees read no bridge. Every run selects exactly one fees ID, as it does a channel and accounts. The deploy workflow's `fees_id` defaults to `fee-<unit_tag>`, and a run fails without that seed. The local root deploys fees too, with a stand-in for the TJAR factory (`MockTokenJarFactory`) and its local ETH/USD feed.

### The ClaimFPC's address

The ClaimFPC has no setup call: the hash of its config is in its address. The config names the `NameRegistry` (in the domain that NameClaims are signed for), the account factory and its implementation, the `NamePortal`, the registration SIPA factory, the `RelayLedger` and the terms of the rails. The rails are constants in `packages/sdk/src/feePaymentMethod/claimFpc/claimFpcDeployConfig.ts`, and `planClaimFpc` there gives the periphery deploy and the L2 contracts deploy the same config and address.

No contract in the config depends on what funds the FPC. So `prepare_root_bindings` first resolves the root to learn their addresses, `prepare_root_inputs` derives the ClaimFPC's address from them for the FeeSplitter and the FPC funder of each bridge, and a run whose root would deploy one of them elsewhere stops. The L2 deploy derives the address again and stops if its ClaimFPC is not the one that they fund.

So a run derives another ClaimFPC, and deploys a FeeSplitter and a jar for it, whenever one of those contracts, a rail's terms, the class or the seed changes. The L2 contracts deploy has to follow each such run.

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

The root declares the three contracts as externals with those code hashes, and checks that the vault's `EXECUTOR`, `LEDGER` and `ROLLUP` are the seed's executor, the seed's ledger and the rollup of the fees. `prepare_root_inputs` and the composer also read the ledger on the L2: it must be visible at the checkpointed tip, with the class that `packages/contracts/pinned/pins.json` pins for `relay_ledger_contract`, and its instance must commit to the seed's vault. The local root takes the relay seed as its `LOCAL_RELAY_JSON` argument and does not read the L2, so the ledger can deploy after it.

### The jar and its address

The Portal owner signs the factory call that creates the jar. The jar's salt is the hash of the setter's address, and the setter pins the FeeSplitter. So another ClaimFPC, vault, ratio or converter gives a new FeeSplitter, setter and jar under the same fees ID, and the same run points the forwarding table at the new jar. The payload of each withdrawal pays the jar too, and takes it from the manifest's `fees`. What the earlier jar and FeeSplitter hold can only fund the earlier ClaimFPC, and withdrawals that wallets built before the run still pay that jar. So the run prints both addresses: convert the jar and call `split()` once those withdrawals have settled.

The deployment's manifest entry lists the fees under `fees`: the L2 address of the ClaimFPC (`fpcBeneficiary`), the fee asset, and the addresses of the FeeSplitter, the jar, the releaser and the setter. The composer requires a bridge of the deployment with that FPC.

An app entry also names the relay deployment of its fees at its top level: `relayLedger`, `relayVault`, `relayExecutor` and `oxideWithdrawer` from the relay seed. The composer composes no app without fees, and it reads the relay contracts and the ledger on the chain again before it publishes. `publish_deployment_manifest` refuses a stored entry that lacks one of the four fields, because the wallet refuses such an entry on mainnet.

## Claiming on L2

The deposit uses the public constant secret, so anyone can claim it on L2, and the claim can only credit the FPC. The FPC address is counterfactual, and the deploy derives it from the root's contracts and the fees seed, whose `claimFpc` matches the funded bridge's ClaimFPC seed (`packages/tooling/l1-deployer/environments/deployments/seeds/<environment>/claim-fpcs/`). The FeeSplitter pays only that address.
