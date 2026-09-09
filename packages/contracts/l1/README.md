# L1 settlement contracts

`SettlementEscrow` pays one invoice: funded with the payer's token at a counterfactual address, it buys the payee exactly the invoiced amount with an exact-output swap and returns the unspent input to the payer. `SettlementEscrowFactory` deploys the clones and is the only caller of either.

Design, router evidence, failure modes and the build work these still need: [`docs/proposals/exact-output-settlement.md`](../../../docs/proposals/exact-output-settlement.md).

There is no `foundry.toml` here yet, on purpose. To build and test meanwhile, point a scratch foundry project at these sources and remap into `vendor/oxide/l1-contracts/node_modules` (OpenZeppelin, `@uniswap/universal-router`, `@uniswap/v4-periphery`, `@uniswap/v4-core`, `forge-std`).
