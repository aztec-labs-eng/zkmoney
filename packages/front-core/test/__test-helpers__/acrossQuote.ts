/** An Across Swap API quote the bridge-in tests check: the request, the profile's contracts, and a fetch that answers it. */
import { vi } from "vitest"
import type { Address } from "viem"
import quoteFixture from "../fixtures/across/swapApprovalExactOutput.json"
import type {
  AcrossContracts,
  TokenDecimals,
} from "../../src/core/services/crossChain/acrossBridgeIn"
import type { BridgeInQuoteRequest } from "../../src/core/services/crossChain/types"

export const request: BridgeInQuoteRequest = {
  originChainId: 84532,
  inputToken: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  destinationChainId: 11155111,
  outputToken: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
  outputSymbol: "USDC",
  outputAmount: 5_000_000n,
  depositor: "0x000000000000000000000000000000000000dEaD",
  recipient: "0x000000000000000000000000000000000000bEEF",
}
export const SPOKE_POOL = quoteFixture.swapTx.to as Address
export const PERIPHERY = `0x${"9e".repeat(20)}` as Address
export const HANDLER = `0x${"4a".repeat(20)}` as Address
/** The origin chain's listed USDC, which an origin swap must bridge to land USDC. */
export const BRIDGED = `0x${"b0".repeat(20)}` as Address
export const CONTRACTS: AcrossContracts = {
  origin: new Map([[84532, [SPOKE_POOL, PERIPHERY]]]),
  bridged: new Map([[84532, new Map([["USDC", BRIDGED]])]]),
  multicallHandler: HANDLER,
}
/** Every token has 6 decimals but those `eighteen` names. */
export const decimalsOf =
  (eighteen: Address[] = []): TokenDecimals =>
  async (_, token) =>
    eighteen.some((t) => t.toLowerCase() === token.toLowerCase()) ? 18 : 6
export const DECIMALS = decimalsOf()

export const respond = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch
