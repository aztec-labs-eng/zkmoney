---
title: Swaps between balances
---

# Swaps between balances

A swap moves value from one of the account's bridges to another, for example from Main's DAI to the WETH bridge. It is one burn from the source bridge through that bridge's `MultiStepExecutor`. When the relayer finalizes the burn on L1, the executor swaps the release on Uniswap V3, and oxide's `PortalDepositAdapter` deposits the output into the destination portal under a commitment that only this account can open. The account then claims that deposit on L2, as it claims a Savings move's. The burn, its record and its release are the ones in [Withdrawals](withdrawals.md#the-burn).

## Privacy boundary

The L1 leg is public. The finalization transaction shows the source portal, the amount it releases, the market the swap trades on, the amount it pays and the destination portal. Nothing in it links either side to an account: the burn hides its owner on L2, and the deposit is made for a fresh commitment derived from the master secret and a random nonce. The swap sheet says this in its privacy note. Amounts and timing can still correlate a burn and a claim when few swaps run, as they can for any withdrawal and deposit.

## Where swaps are found

Oxide lists swaps as a `features` entry with project `swap`. The feature binds each bridge it serves by a role, such as `dai` or `weth`, and lists its contracts:

- `<role>MultiStepExecutor`, such as `daiMultiStepExecutor`: the `MultiStepExecutor` of the bridge in that role. Contract keys are camelCase identifiers, as config profiles require. A swap out of the bridge burns into it.
- `uniswapV3Adapter` and `portalDepositAdapter`: the stateless adapters that the executor's steps call.
- `uniswapV3Quoter`: a Uniswap V3 QuoterV2. The wallet prices a route with it before the burn.

The feature's `poolFee` variable picks the Uniswap V3 fee tier; it defaults to 0.05%. Front-core's `resolveBridgeSwaps` (`swapDeployment.ts`) reads the feature, and leaves out a role without a bridge or an executor. The web wallet shows swaps only when the feature binds the pinned bridge, the one Main holds, and at least one other (`getBridgeSwaps` in `swapsGateway.ts`).

The sandbox deploys a WETH bridge and the feature between it and DAI unless `OXIDE_SANDBOX_SWAPS=0` (`packages/tooling/sandbox-env/scripts/lib/sandboxSwaps.ts`). Its mock Universal Router and `MockQuoterV2` trade at the price feed's $3,000. The WETH bridge has no forwarding-table row, so it takes no SIPA deposits and the deposit screen does not list it.

## What a swap pays

`quoteSwap` (front-core `swapQuote.ts`) prices every amount in the source token before the burn:

- **Protocol fee** (`withdrawalFee`): the source executor's `FEE`, paid to its beneficiary.
- **Network fee** (`relayerTip`): what the relayer that finalizes the swap is paid. The sdk's `quoteBridgeSwapTip` prices `BRIDGE_SWAP_GAS` at the relayer's quote price with the wallet's margin. A `MultiStepExecutor` has no withdrawal subsidy, so nothing is netted. A WETH tip is valued at the ETH/USD feed.
- **zk.money fee** (`walletFee`): the wallet's own cut, in basis points of the amount. `WALLET_SWAP_FEE` sets it to zero. When it names a rate and a recipient, the payload carries it as a fixed transfer before the swap.

The rest (`amountIn`) is swapped. The quoter's answer is `expectedOut`. The payload commits to `minOut`, which is `expectedOut` less the slippage allowance (0.5% by default). The sheet shows the rate, each fee, what lands, the least that can land and the estimated time, which reuses a Savings move's estimate because a swap has the same legs. A confirm requotes, and stops with the new figures when `minOut` fell since the review.

## When the route does not pay

If the market moved past `minOut`, or the destination portal refuses the deposit, the finalization reverts and the withdrawal stays pending. `MultiStepExecutor.recover` can then pay the source token to an L1 recipient that the account's recovery key signs for. The wallet derives the recovery salt from the master secret and the swap's nonce (`deriveSwapSalts`), so a restored wallet can derive it again. The wallet has no screen for this recovery yet.

## Settling

The swap's record (`SwapMove`, kept by `SwapMoveStorage`) holds the nonce, the commitment and the destination portal. The settle pass (`settleSwap`) searches the destination portal's `Deposit` events for the commitment with the Savings move search (`findDeposit`), then claims the deposit on the destination's token with the swap's recipient salt.
