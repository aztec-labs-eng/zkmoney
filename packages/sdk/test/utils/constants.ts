import { PayLinkAsset } from "../../src/services/paylink/types"

export const SHARED_MUTABLE_DELAY_BLOCKS = 25 // 10 blocks == 360 secs
export const SANDBOX_URL = "http://localhost:8080"
export const L1_RPC_URL = "http://localhost:8545"
export const TIMEOUT = 300_000

export const DEFAULT_ACCOUNT_INDEX = 0
export const SENDER_ACCOUNT_INDEX = 1
export const RECEIVER_ACCOUNT_INDEX = 2
export const MINT_AMOUNT = 1000000000000000000n
export const PAYLINK_SERVICE_URL = "http://localhost:5020"

export const TEST_TOKEN: PayLinkAsset = {
  name: "USDC",
  symbol: "USDC",
  address: "",
  decimals: 9,
}

export const TEST_TOKEN_TYPE = "USDC"
