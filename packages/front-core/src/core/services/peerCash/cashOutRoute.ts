import { CctpFinality } from "@oxide/l1-contracts/cctp_bridge_on_withdraw.js"
import {
  adapters,
  encodeMultiStepPayload,
  withdrawalRoute,
} from "@oxide/l1-contracts/multi_step/index.js"
import { pad, zeroAddress, type Address, type Hex } from "viem"
import type { CashOutDeployment } from "./cashOutDeployment"
import { WalletError } from "../../../engine/errors"

export const BASE_CHAIN_ID = 8453
/** Base's CCTP domain. */
export const BASE_CCTP_DOMAIN = 6

/** DAI the gas lane spends on ETH for the Base account. */
export const CASH_OUT_GAS_DAI = 10n ** 18n
/**
 * The least ETH the gas lane accepts: enough for the mint, the order and its close on Base. One DAI clears it while ETH
 * is under about $20,000.
 */
export const CASH_OUT_MIN_GAS_ETH = 50_000_000_000_000n
/** Seconds solvers have to fill the gas lane on Base, and until its DAI can be refunded on L1. */
const GAS_FILL_WINDOW = 30 * 60
const GAS_EXPIRY_WINDOW = 6 * 60 * 60

const DAI_PER_USDC_UNIT = 10n ** 12n

export interface CashOutRouteInput {
  deployment: CashOutDeployment
  /** DAI the executor receives: the burn less its prover tip. */
  arriving: bigint
  /** DAI the executor pays the relayer that releases the burn. */
  relayerTip: bigint
  /** The cash-out's Base account. It also takes the gas lane's refund on L1. */
  recipient: Address
  recoveryCommitment: Hex
  /** The LI.FI order's nonce: unique per cash-out. */
  lifiNonce: bigint
}

export interface CashOutRoute {
  userPayload: Buffer
  /** USDC that reaches the Base account, at the least. */
  minUsdc: bigint
}

/**
 * The least USDC a cash-out lands on Base from `arriving` DAI: what is left after the relayer tip and the gas lane,
 * swapped at par less 0.1% for a PSM fee set later. Zero when nothing is left.
 */
export function cashOutListedUsdc(arriving: bigint, relayerTip: bigint): bigint {
  const swapped = arriving - relayerTip - CASH_OUT_GAS_DAI
  return swapped > 0n ? ((swapped / DAI_PER_USDC_UNIT) * 999n) / 1000n : 0n
}

/**
 * A withdrawal route that lands a cash-out on Base: one DAI buys ETH there through LI.FI for the account's gas, and the
 * rest becomes USDC through the Maker PSM and crosses on CCTP. A standard CCTP transfer takes no fee, so the PSM's
 * output is what is minted.
 */
export function buildCashOutRoute(input: CashOutRouteInput): CashOutRoute {
  const { deployment: d, recipient } = input
  const minUsdc = cashOutListedUsdc(input.arriving, input.relayerTip)
  if (minUsdc === 0n)
    throw new WalletError("invariant", "The cash-out is too small to cover its gas and tip")
  const { makerPsm, cctp, lifi } = adapters({
    chainId: 1n,
    configs: {
      makerPsm: { address: d.makerPsm.adapter },
      cctp: { address: d.cctpAdapter, usdc: d.usdc },
      lifi: {
        address: d.lifi.adapter,
        inputSettler: d.lifi.inputSettler,
        inputOracle: d.lifi.inputOracle,
      },
    },
  })
  const route = withdrawalRoute({ token: d.dai })
    .fixed(CASH_OUT_GAS_DAI, (lane) =>
      lane.end(
        lifi.open({
          token: d.dai,
          destinationChainId: BigInt(BASE_CHAIN_ID),
          outputOracle: pad(d.lifi.baseOutputOracle, { size: 32 }),
          outputSettler: pad(d.lifi.baseOutputSettler, { size: 32 }),
          outputToken: pad(zeroAddress, { size: 32 }),
          recipient,
          minOut: CASH_OUT_MIN_GAS_ETH,
          refundTo: recipient,
          nonce: input.lifiNonce,
          fillWindow: GAS_FILL_WINDOW,
          expiryWindow: GAS_EXPIRY_WINDOW,
          context: "0x",
        }),
      ),
    )
    .remainder((lane) =>
      lane
        .step(
          makerPsm.buyGem({
            psm: { address: d.makerPsm.psm, stable: d.dai, gem: d.usdc },
            minOut: minUsdc,
          }),
        )
        .end(
          cctp.deposit({
            destinationDomain: BASE_CCTP_DOMAIN,
            recipient,
            maxFee: 0n,
            minFinalityThreshold: CctpFinality.Standard,
          }),
        ),
    )
  return {
    userPayload: encodeMultiStepPayload({
      relayerTip: input.relayerTip,
      recoveryCommitment: input.recoveryCommitment,
      ...route,
    }),
    minUsdc,
  }
}
