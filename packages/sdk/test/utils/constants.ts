import { parseUnits } from "viem"
import {
  AZTEC_NODE_URL,
  DEFAULT_DECIMALS,
  L1_RPC_URL as CORE_L1_RPC_URL,
  PUBLIC_TX_LIMIT_USD,
} from "@obsidion/core/constants"
import type { PayLinkAsset } from "../../src/services/paylink/types.js"

export const SHARED_MUTABLE_DELAY_BLOCKS = 25 // 10 blocks == 360 secs
export const SANDBOX_URL = AZTEC_NODE_URL
export const L1_RPC_URL = process.env.SANDBOX_L1_RPC_URL || CORE_L1_RPC_URL.LOCAL
export const TIMEOUT = 300_000

export const DEFAULT_ACCOUNT_INDEX = 0
export const SENDER_ACCOUNT_INDEX = 1
export const RECEIVER_ACCOUNT_INDEX = 2
export const MINT_AMOUNT = 1000000000000000000n
/**
 * The `TX_AMOUNT_CAP()` of an invented 18-decimal portal, for the tests of every package. It is 10%
 * over the published limit, as a real portal's cap is above it, so a case can reach either limit
 * first. No deployment has this value: web-wallet's `DEMO_TX_AMOUNT_CAP` is the real bridge's cap.
 */
export const TX_AMOUNT_CAP = (parseUnits(String(PUBLIC_TX_LIMIT_USD), DEFAULT_DECIMALS) * 11n) / 10n

export const TEST_TOKEN: PayLinkAsset = {
  name: "BOLD",
  symbol: "BOLD",
  address: "",
  decimals: 9,
}

export const TEST_TOKEN_TYPE = "BOLD"
