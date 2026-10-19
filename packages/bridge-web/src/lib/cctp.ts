import { type Address, type Hex, pad, stringToHex, zeroHash } from "viem"
import { ETHEREUM_CCTP_DOMAIN } from "../config/chains"

/**
 * CCTP V2, EVM. Same TokenMessengerV2 on every supported EVM mainnet (EDGE excepted, not
 * offered here). Source: developers.circle.com/cctp/references/contract-addresses.
 */
export const TOKEN_MESSENGER_V2: Address = "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d"

export const IRIS_API = "https://iris-api.circle.com"

/** Fast Transfer. 2000 is Standard (full source finality, no protocol fee). */
export const FAST_FINALITY = 1000

/**
 * The static Forwarding Service hook: ASCII `cctp-forward`, version 0, no extra data, right
 * padded to 32 bytes. Circle reads it off the burn and relays the mint on Ethereum itself, so
 * the user never needs ETH. developers.circle.com/cctp/concepts/forwarding-service.
 */
export const FORWARD_HOOK: Hex = pad(stringToHex("cctp-forward"), { size: 32, dir: "right" })

export const tokenMessengerV2Abi = [
  {
    type: "function",
    name: "depositForBurnWithHook",
    stateMutability: "nonpayable",
    inputs: [
      { name: "amount", type: "uint256" },
      { name: "destinationDomain", type: "uint32" },
      { name: "mintRecipient", type: "bytes32" },
      { name: "burnToken", type: "address" },
      { name: "destinationCaller", type: "bytes32" },
      { name: "maxFee", type: "uint256" },
      { name: "minFinalityThreshold", type: "uint32" },
      { name: "hookData", type: "bytes" },
    ],
    outputs: [],
  },
] as const

export interface CctpFeeTier {
  finalityThreshold: number
  /** Protocol fee in basis points; may be fractional. */
  minimumFee: number
  /** Forwarding fee in USDC subunits by urgency. */
  forwardFee: { low: string; med: string; high: string }
}

/** Fee tiers for a burn from `srcDomain` to Ethereum, with forwarding. Quote right before send. */
export async function fetchCctpFees(
  srcDomain: number,
  fetchImpl: typeof fetch = fetch,
): Promise<CctpFeeTier[]> {
  const url = `${IRIS_API}/v2/burn/USDC/fees/${srcDomain}/${ETHEREUM_CCTP_DOMAIN}?forward=true`
  const res = await fetchImpl(url)
  if (!res.ok) throw new Error(`Circle fee quote failed (${res.status})`)
  const body = (await res.json()) as unknown
  if (!Array.isArray(body)) throw new Error("Circle fee quote: unexpected shape")
  return body as CctpFeeTier[]
}

/**
 * `maxFee` for a Fast Transfer with forwarding: the protocol fee on `amount` (bps, rounded up)
 * plus the medium forwarding fee. Circle recommends `med` or higher. If the tier is missing the
 * caller should fall back to Standard (threshold 2000) or refuse.
 */
export function computeMaxFee(amount: bigint, tiers: CctpFeeTier[], finality = FAST_FINALITY): bigint {
  const tier = tiers.find((t) => t.finalityThreshold === finality)
  if (!tier) throw new Error(`Circle quotes no tier for finality ${finality}`)
  // amount ≤ $2,500 in 6-decimal subunits fits a double exactly; bps may be fractional.
  const protocolFee = BigInt(Math.ceil((Number(amount) * tier.minimumFee) / 10_000))
  return protocolFee + BigInt(tier.forwardFee.med)
}

export interface BurnArgs {
  amount: bigint
  mintRecipient: Address
  burnToken: Address
  maxFee: bigint
}

/** Argument tuple for `depositForBurnWithHook`, destination Ethereum, any caller may mint. */
export function burnArgs({ amount, mintRecipient, burnToken, maxFee }: BurnArgs) {
  return [
    amount,
    ETHEREUM_CCTP_DOMAIN,
    pad(mintRecipient, { size: 32 }),
    burnToken,
    zeroHash,
    maxFee,
    FAST_FINALITY,
    FORWARD_HOOK,
  ] as const
}

export type CctpMessageStatus = "pending_confirmations" | "complete" | string

/** Status of the burn's message. `complete` means attested; with forwarding Circle also minted. */
export async function fetchCctpMessageStatus(
  srcDomain: number,
  txHash: Hex,
  fetchImpl: typeof fetch = fetch,
): Promise<CctpMessageStatus | null> {
  const url = `${IRIS_API}/v2/messages/${srcDomain}?transactionHash=${txHash}`
  const res = await fetchImpl(url)
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`Circle message status failed (${res.status})`)
  const body = (await res.json()) as { messages?: { status?: string }[] }
  return body.messages?.[0]?.status ?? null
}
