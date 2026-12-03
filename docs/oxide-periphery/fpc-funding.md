# FPC Funding

A Fee Paying Contract (FPC) pays the fee juice of L2 operations, so a user who holds only portal tokens can transact. Protocol fees keep the FPC funded, so no operator has to top it up by hand.

```mermaid
flowchart LR
  S[SIPAs] -- deposit fee --> C[Fee converter]
  W[Withdrawal executors] -- withdrawal fee --> C
  C -- AZTEC --> P[FeePool]
  P -- AZTEC, up to the rate cap --> F[FPCFunderFeePool]
  F -- fee juice deposit --> J[Fee juice portal]
  J -. claim on L2, by anyone .-> FPC
```

## Fees

The Oxide core does not enforce fees. Fees belong to the app level, so a user who calls the contracts directly can avoid them. Each fee is in the token of its flow.

- Deposits: a SIPA reads the fee from the `ForwardingTable` (see [l1-user-account-management.md](./l1-user-account-management.md)). The fee can be 0.
- Withdrawals: some executors charge a fixed fee, and others expect the user to set the fee (see [withdraw_and_execute.md](https://github.com/aztec-labs-eng/oxide/blob/main/engineering-design-docs/withdraw_and_execute.md)).

## Fee converter

The fee converter converts the fees in all tokens to AZTEC, the fee asset of the rollup. It has no owner and no fixed swap route, and anyone can complete a conversion. It does not sell when it does not have a recent price that it can trust.

## FeePool and funder

The `FeePool` pays each of its spenders up to the spender's rate cap. The `FPCFunderFeePool` is a spender. Each call bridges all that it can pull, if that is at least a minimum amount. The spender's `amountPerPeriod` must be at least the funder's minimum, and its `idleTimeout` must give the pool time to collect that minimum. The funder pays no bounty, because relayers are expected to call it as part of their normal work.

The funder is pinned to one rollup version. When that rollup is no longer canonical, the funder stops, and anyone can remove it from the pool.

## Deployment

The deployer's `fees` unit deploys the `FeePool`, its `FPCFunderFeePool` and the fee converter: a Uniswap TJAR jar and its `ExchangeReleaser`, which the factory creates, and the `TokenJarThresholdSetter` that opens the jar at the ETH/USD price. Its seed, `seeds/<environment>/fees/<id>.json`, holds the `claimFpc` inputs of the ClaimFPC that the funder refills (its class ID, salt and password hash, as the bridge's `claim-fpcs` seed gives them), the fee asset, the funder's spender terms and the converter. The deployer derives the FPC's L2 address from those inputs, so the fees read no bridge. Every run selects exactly one fees ID, as it does a channel and accounts. The deploy workflow's `fees_id` defaults to `fee-<unit_tag>`, and a run fails without that seed. The local root deploys fees too, with a stand-in for the TJAR factory (`MockTokenJarFactory`) and its local ETH/USD feed.

The `FeePool` owner, the Portal owner, also signs the factory call that creates the jar. The jar's salt comes from the fees ID, so the jar, and with it the fee asset, the converter and the spender terms, are fixed for the ID. The forwarding table of the run pays the jar, and so do the withdrawal executors of each bridge of the run. The fee beneficiary is an immutable of each executor, so a bridge whose executors paid another address gets new executors and withdrawal subsidies. The minimum of the funder can change: a new minimum deploys a new funder, which the owner appends to the pool. Other changes need a new fees ID.

The deployment's manifest entry lists the fees under `fees`: the funded FPC's L2 address (`fpcBeneficiary`), the fee asset, and the addresses of the pool, the funder, the jar, the releaser and the setter. The composer requires a bridge of the deployment with that FPC. A relayer started with `--allow-unprofitable` calls the funder of the fees that fund its pinned bridge's FPC ([relayer.md](./relayer.md)).

## Claiming on L2

The deposit uses the public constant secret, so anyone can claim it on L2, and the claim can only credit the FPC. The FPC address is counterfactual, and the deploy derives it from the fees seed, whose `claimFpc` matches the funded bridge's ClaimFPC seed (`packages/tooling/l1-deployer/environments/deployments/seeds/<environment>/claim-fpcs/`). The funder binds the address, so a new FPC address needs a new funder.
