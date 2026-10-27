---
title: Hyperliquid funding
---

# Hyperliquid funding

The wallet funds a separate Hyperliquid trading account from the private DAI balance, and returns USDC from that account to the private balance. It has no trading screen. The user trades on Hyperliquid with the account's key. The build turns the route on with `VITE_PERPS=true`, and mainnet also needs `VITE_PERPS_MAINNET=true`. The withdraw method step offers it where the manifest names a `cctpBridgeEscrowFactory`, the operation executor, the withdrawal subsidy and the account factory.

## Privacy promise

The route gives separation, not invisibility. Nothing on chain links the Hyperliquid account to the zk.money account or to the user's other addresses. Hyperliquid itself is public: anyone can read the account's balance, positions, orders and trades. Each funding and each return is also a public transfer of a visible amount at a visible time, so matching amounts and times can link them. The screen states both facts before the first funding, and the copy lives in front-core `perpsAccess.ts`.

## The Hyperliquid account

The account is an EVM key that the wallet derives from its master secret: `keccak256(msk ‖ "zkmoney:hyperliquid-account:<index>") mod n`, with index 0 (front-core `deriveHyperliquidKey`). It is not the account's L1 key or any other key the wallet holds. A wallet restored from its passkey derives the same key, so Hyperliquid funds survive a lost device. The screen shows the key on request, for import into a wallet that trades on Hyperliquid, after the user ticks that anyone with the key can withdraw everything in the account. That key controls only the Hyperliquid account. A Hyperliquid agent key with no withdrawal rights would be safer, but Hyperliquid's own app does not sign in with one, so it serves only API trading.

## Funding

A funding is one burn, like a [swap-on-withdraw](withdrawals.md#swap-on-withdraw), into a counterfactual `CCTPBridgeEscrow` on its HyperCore route. The escrow is oxide's, built by oxide-client's `buildCctpBridgeOnWithdraw`.

1. The burn pays the escrow through the plain withdrawal executor, and broadcasts the escrow's `deployAndExecute` under a `Balance` condition.
2. A relayer releases the burn, which funds the escrow with DAI.
3. A relayer runs the escrow. It swaps the DAI to USDC on the 3pool and calls CCTP V2 `depositForBurnWithHook` to HyperEVM (domain 19), with Circle's `CctpForwarder` as mint recipient and the HyperCore hook naming the account.
4. Circle attests the Fast Transfer, and the forwarder credits the account's HyperCore spot balance.
5. The user moves the USDC from spot to the trading (perp) balance with a signed `usdClassTransfer`.

Nobody needs ETH, HYPE or USDC on any chain: relayers take DAI tips, Circle takes its fee in USDC, and Hyperliquid's actions are signatures. The quote (front-core `quotePerpsFunding`) prices the release tip, the escrow tip (sdk `quoteCctpEscrowTip`, which simulates the relayer's run as the Sky escrow tip does), Circle's `maxFee` (its protocol fee plus the high forwarding fee) and Hyperliquid's 1 USDC activation fee for a new account. It refuses an amount that would deliver less than 1 USDC at the swap floor.

The withdrawal record carries `cctpBridge`, the escrow args, and the burn's recovery memo carries them too (sdk `withdrawalMemo.ts`, entries `0x0b` to `0x0f`). A rescan keeps them only when they derive the escrow the burn paid. The recovery commitment's salt derives from the master secret and the escrow nonce (front-core `deriveCctpEscrowRecoverySalt`), so a restored wallet can recover DAI from an escrow that never ran.

## Return

A return signs a Hyperliquid `sendToEvmWithData` with the account key (front-core `sendPerpsReturn`). It burns USDC from the trading balance through CCTP from HyperEVM to Ethereum (domain 0), with a fresh zk.money deposit address as recipient. Empty hook data asks Circle's Forwarding Service to mint on Ethereum, so nobody pays Ethereum gas. The wallet publishes the deposit address before it signs, and the relayer sweeps the USDC into DAI like any other deposit. The quote takes Circle's highest forwarding fee to Ethereum (`fetchCctpFees` with `sourceDomain` 19). Hyperliquid's own withdrawal fee is not published by any API the wallet reads, so the screen says it comes on top.

## Route choice

CCTP V2 is the only rail on both legs. The research brief assumed USDC on Arbitrum and Hyperliquid's Arbitrum bridge. CCTP reaches HyperCore directly in both directions, so the route has no Arbitrum leg, no bridge filler risk, no gas on Arbitrum, and one fewer public hop to correlate.

## Regional gate

The wallet cannot see where a user is: the edge passes the viewer's country only to the analytics route. The gate is a declaration that the user makes before the first funding, versioned by `PERPS_ACCESS_VERSION`. The restricted list follows Hyperliquid's own terms and awaits legal review.

## Sandbox

The sandbox deploys a `CCTPBridgeEscrowFactory` over its 3pool and a `MockTokenMessengerV2`, which records the burn and keeps the USDC. A sandbox funding therefore ends at the mock. The screen reads Hyperliquid's testnet for account state, and a return needs a real network. `packages/sdk/test/oxide/cctpBridgeOnWithdraw.sandbox.test.ts` runs a funding from burn to the recorded HyperCore burn, and rescans its memo.

## Known gaps

- The withdrawal detail sheet shows a funding as a withdrawal to the escrow. It has no "Run it yourself" or "Recover" action for a CCTP escrow yet, although sdk `buildCctpEscrowRunCall` and `buildCctpEscrowRecoverCall` build both calls.
- The escrow is oxide's disposable `CCTPBridgeEscrow`. Oxide's `MultiStepExecutor` with its `CctpAdapter` (oxide #1407 and #1417) will replace it, and only front-core `perpsFunding.ts` builds it.
