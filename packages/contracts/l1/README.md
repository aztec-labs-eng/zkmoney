# L1 settlement contracts

`SettlementEscrow` pays one invoice: funded with the payer's token at a counterfactual address, it buys the payee exactly the invoiced amount with an exact-output swap and returns the unspent input to the payer. `SettlementEscrowFactory` deploys the clones and is the only caller of either.

Design, router evidence, failure modes and the build work these still need: [`docs/proposals/exact-output-settlement.md`](../../../docs/proposals/exact-output-settlement.md).

Build and test with `pnpm build:l1` / `pnpm test:l1` from `packages/contracts` (`forge` on the PATH). `foundry.toml` mirrors the vendor pin's compiler settings and remaps the five dependencies (OpenZeppelin, `@uniswap/universal-router`, `@uniswap/v4-periphery`, `@uniswap/v4-core`, `forge-std`) into `vendor/oxide/l1-contracts/node_modules`, which that package's own install populates (`scripts/dev-env/sandbox-up.sh` runs it). `script/DeploySettlementEscrowFactory.s.sol` pins the mainnet constructor arguments; the factory address it prints is `INVOICE_SCANNER_SETTLEMENT_ESCROW_FACTORY` for the invoice-scanner, whose `src/pay/settlementEscrow.ts` encodes `Terms` against the vector `test/SettlementEscrowTerms.t.sol` pins.
