/**
 * Accountless request payment: build the EIP-681 URI a visitor pays from any
 * L1 wallet. A packet with `sipaAddress` already carries the self-broadcast SIPA, so the QR
 * can paint from the fragment; packets without one still CCIP-resolve (slow — the resolver
 * proves per resolution). Pure async with injected deps; the screen owns
 * single-flight and retry. No wallet, no PXE.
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
  requesterL2Address?: string
  /** Tag pin failed or the @tag no longer matches — the SIPA is still the payee. */
  tagWarning?: string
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
  const token = requireTupleField(deps.tuple, "token") as Address
  requireTupleField(deps.tuple, "depositFeeStore")

  const feeAtomic = await readDepositFee(
    deps.publicClient,
    requireTupleField(deps.tuple, "depositFeeStore") as Address,
    token,
  )

  const pin = await pinRequester(packet, deps)
  const sipaAddress = packet.sipaAddress
    ? (packet.sipaAddress as Address)
    : await (async () => {
        // CCIP resolutions still fail closed — those addresses are derived from the live tag.
        if (pin.error) throw new Error(pin.error)
        return resolveSipaViaCcip(packet, deps)
      })()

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
    requesterL2Address: pin.l2Address,
    ...(pin.error && packet.sipaAddress ? { tagWarning: pin.error } : {}),
  }
}

async function resolveSipaViaCcip(
  packet: RequestInlinePacket,
  deps: {
    tuple: OxideEnvTuple
    publicClient: PublicClient
    timeoutMs?: number
  },
): Promise<Address> {
  const registry = requireTupleField(deps.tuple, "registry") as Address
  const ensDomain = requireTupleField(deps.tuple, "ensDomain")
  const timeoutMs = deps.timeoutMs ?? 60_000
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Address resolution timed out — try again")), timeoutMs)
  })
  try {
    return await Promise.race([
      resolveSipaAddress(deps.publicClient, registry, `${packet.requesterTag}.${ensDomain}`),
      deadline,
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function pinRequester(
  packet: RequestInlinePacket,
  deps: { resolveRequester(tag: string): Promise<RegistryTagResolution> },
): Promise<{ l2Address?: string; error?: string }> {
  try {
    const resolution = await deps.resolveRequester(packet.requesterTag)
    if (resolution.status !== "resolved") {
      return { error: `@${packet.requesterTag} is no longer registered` }
    }
    if (
      packet.requesterAddress &&
      resolution.l2Address.toLowerCase() !== packet.requesterAddress.toLowerCase()
    ) {
      return {
        l2Address: resolution.l2Address,
        error: `@${packet.requesterTag} no longer matches this payment request`,
      }
    }
    return { l2Address: resolution.l2Address }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}
