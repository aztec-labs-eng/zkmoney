/**
 * What a SIPA implementation's sweep deposits into: the portal it is bound to, the fee taken off the balance, and the
 * portal's per-transaction cap. All four are immutables, so a caller can cache them per implementation. A deposit made
 * under an earlier deployment keeps its own portal here, whichever deployment the wallet has selected now.
 */
import type { Address, PublicClient } from "viem"
import { OxidePortalAbi, readSipaPlumbing, SIPAAbi } from "@oxide/l1-contracts"

export interface SipaPortalTerms {
  /** `PORTAL()`. */
  portal: Address
  /** `UNDERLYING()`: the portal's settlement token. */
  token: Address
  /** `DEPOSIT_FEE()`: paid to the relayer out of every sweep. */
  depositFee: bigint
  /** The portal's `TX_AMOUNT_CAP()`: the most one sweep may deposit. */
  txAmountCap: bigint
}

export async function readSipaPortalTerms(
  client: PublicClient,
  implementation: Address,
): Promise<SipaPortalTerms> {
  const [{ portal, depositFee }, token] = await Promise.all([
    readSipaPlumbing(client as never, implementation),
    client.readContract({ address: implementation, abi: SIPAAbi, functionName: "UNDERLYING" }),
  ])
  const txAmountCap = await client.readContract({
    address: portal,
    abi: OxidePortalAbi,
    functionName: "TX_AMOUNT_CAP",
  })
  return { portal, token: token as Address, depositFee, txAmountCap }
}
