/**
 * Accountless request payment: resolve a one-time SIPA deposit address for the
 * requester's tag (CCIP gateway — slow, the resolver proves per resolution)
 * and build the EIP-681 URI a visitor pays from any L1 wallet. Pure async with
 * injected deps; the screen owns single-flight and retry. No wallet, no PXE.
 *
 * Fee model: a SIPA deposit credits gross − depositFee on L2, so fulfilling a
 * request of X means sending X + fee. Amounts at or below the fee are lost to
 * the sweep revert — the screen must surface the floor for any-amount links.
 */
import type { Address, PublicClient } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { RegistryTagResolution, RequestInlinePacket } from "@obsidion/front-core"
import { readDepositFee, resolveSipaAddress } from "@obsidion/sdk"
import { requireTupleField } from "../../config/oxideTuple"
import { buildErc20TransferUri, buildErc20TransferUriWithoutAmount } from "./eip681"

export interface AccountlessResolveResult {
  sipaAddress: string
  feeAtomic: bigint
  /** amountAtomic + fee for a fixed-amount request; 0n for an any-amount link. */
  grossAtomic: bigint
  paymentUri: string
  requesterL2Address: string
}

export async function resolveAccountlessRequest(
  packet: RequestInlinePacket,
  deps: {
    tuple: OxideEnvTuple
    publicClient: PublicClient
    resolveRequester(tag: string): Promise<RegistryTagResolution>
    chainId: number
    timeoutMs?: number
  },
): Promise<AccountlessResolveResult> {
  const registry = requireTupleField(deps.tuple, "registry") as Address
  const ensDomain = requireTupleField(deps.tuple, "ensDomain")
  const token = requireTupleField(deps.tuple, "token") as Address
  requireTupleField(deps.tuple, "depositFeeStore")

  const resolution = await deps.resolveRequester(packet.requesterTag)
  if (resolution.status !== "resolved") {
    throw new Error(`@${packet.requesterTag} is no longer registered`)
  }
  if (
    packet.requesterAddress &&
    resolution.l2Address.toLowerCase() !== packet.requesterAddress.toLowerCase()
  ) {
    throw new Error(`@${packet.requesterTag} no longer matches this payment request`)
  }

  const feeAtomic = await readDepositFee(
    deps.publicClient,
    requireTupleField(deps.tuple, "depositFeeStore") as Address,
    token,
  )

  const timeoutMs = deps.timeoutMs ?? 60_000
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Address resolution timed out — try again")), timeoutMs)
  })
  let sipaAddress: Address
  try {
    sipaAddress = await Promise.race([
      resolveSipaAddress(deps.publicClient, registry, `${packet.requesterTag}.${ensDomain}`),
      deadline,
    ])
  } finally {
    clearTimeout(timer)
  }

  const fixed = packet.amountAtomic > 0n
  const grossAtomic = fixed ? packet.amountAtomic + feeAtomic : 0n
  const paymentUri = fixed
    ? buildErc20TransferUri({ token, chainId: deps.chainId, to: sipaAddress, rawAmount: grossAtomic })
    : buildErc20TransferUriWithoutAmount({ token, chainId: deps.chainId, to: sipaAddress })

  return {
    sipaAddress,
    feeAtomic,
    grossAtomic,
    paymentUri,
    requesterL2Address: resolution.l2Address,
  }
}
