import type { Hex } from "viem"
import { WalletError } from "../../../engine/errors"

export const IRIS_API_URL = "https://iris-api.circle.com"
/** Ethereum's CCTP domain: where a cash-out's burn starts. */
export const ETHEREUM_CCTP_DOMAIN = 0

const TIMEOUT_MS = 10_000

export interface CctpMessage {
  message: Hex
  attestation: Hex
}

interface IrisMessages {
  messages?: { message?: Hex; attestation?: Hex; status?: string }[]
}

/**
 * The CCTP message a source tx burned, once Circle has attested it. Undefined before then, and while Circle has not
 * seen the tx: it answers 404 until it does.
 */
export async function attestedCctpMessage(
  txHash: Hex,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
  apiUrl = IRIS_API_URL,
): Promise<CctpMessage | undefined> {
  const response = await fetchImpl(
    `${apiUrl}/v2/messages/${ETHEREUM_CCTP_DOMAIN}?transactionHash=${txHash}`,
    { signal: AbortSignal.timeout(TIMEOUT_MS) },
  )
  if (response.status === 404) return undefined
  if (!response.ok)
    throw new WalletError("unknown", `Circle's attestation API returned ${response.status}`)
  const [first] = ((await response.json()) as IrisMessages).messages ?? []
  if (first?.status !== "complete" || !first.message || !first.attestation) return undefined
  return { message: first.message, attestation: first.attestation }
}
