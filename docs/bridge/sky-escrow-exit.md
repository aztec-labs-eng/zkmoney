---
title: Sky escrow exit
---

# Sky escrow exit

Before Savings moved through the holdings engine, a user put funds into Sky savings through a Sky escrow: a burn from Main into a counterfactual escrow that deposited sUSDS into the sUSDS bridge. Production still holds those shares as zk-sUSDS. The wallet keeps the way out, and nothing else: an escrow position stays visible on Savings and moves to Main, and its moves keep their history. New funds go into Sky through the engine's yield holding. This code is legacy kept for recovery; it goes once the last escrow position is empty on production.

## Where the position is found

Oxide lists Sky savings as a feature of the pinned deployment: `fea-sky-<tag>` with project `sky`, the bridges it binds by role (`sUsds`, and `dai` for the DAI bridge a move out deposits into), and its contracts, the `SkyEscrowFactory` and the `SkyWithdrawalExecutor`. Front-core's `featureSkySavings` reads the pairing, the factory and the executor off the feature; a feature without a usable bridge or contract lists no position. The web wallet takes the first such feature of the pinned deployment, with the pinned bridge as Main (`getSkyEscrow` in `features/savings/escrow/escrowGateway.ts`). Where the manifest has none, the session builds no escrow source, reads no zk-sUSDS for it, and runs no escrow work.

The position shows as the exit-only yield holding Sky Savings (older) once its shares are read above zero, in the Savings total and under the balance. It never shows where a listed holding holds the same zk-sUSDS token: there the engine's holding shows those shares and moves them. Its escrow moves still settle, replay and keep their rows.

## A move out

A move out burns zk-sUSDS through the Sky executor into an escrow; Main's relayer releases the burn, the executor redeems the shares to DAI and funds the escrow, and the relayer runs the escrow into the DAI bridge. The settle pass claims that deposit on Main. `quoteSavingsMove` prices the release tip and the escrow tip in DAI on L1; the Sky executor takes no fee. Before the burn the wallet reads the factory's `DAI_PORTAL()` and `SUSDS_PORTAL()` and refuses a move unless they are the feature's bridges (`assertSkyFactoryPortals`). There is no move in: a move into the engine's Sky holding is a different route from Main, not the escrow's burn.

Each move is a `SavingsMoveRecord` in the browser's `SavingsMoveStorage`, keyed by its burn's `localId`. A burn carries the move's escrow and nonce in its recovery memo (`skyMove`), so a fresh device rebuilds it: the escrow replay rescans the Main and zk-sUSDS tokens' burns, tells a Sky executor from a plain one by the manifest's Sky features, and settles; the settle pass adopts a rebuilt burn the store does not know. The replay marks `escrowReplayed`, which `settled` waits for beside `movesReplayed`. While a move is open the settle task runs every 30 seconds.

A stalled move offers its exits on its detail sheet: finalize the burn on the Savings bridge and its co-signer when no relayer has released it, run the escrow when the release paid it and nobody has run it since, or send the escrow's DAI to an Ethereum address with the account's passkey.

An older move's escrow deposits into the bridges its own factory moves between; the settle pass finds them across the manifest's deployments by the factory the move records (`skyBridgesOfFactory`).

## Sandbox

The sandbox deploys the escrow factory and the Sky executor beside the sUSDS bridge and lists `fea-sky-<label>` ([sandbox-env](../../packages/tooling/sandbox-env/README.md#sky-savings)). Its `sky` holdings row lists `fea-vault-sky-<label>` over the same zk-sUSDS, which hides the position; a profile without that holding shows it, as production's does.
