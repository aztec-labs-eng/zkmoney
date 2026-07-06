/**
 * Read + verify an account's published XMTP binding from its OxideAccount KV
 * slot (`XMTP_KV_KEY`). Returns the bound XMTP address, or null when the slot is
 * empty or the envelope fails verification.
 *
 * Contract read (`getData`) — sdk-layer. A transport failure PROPAGATES; the
 * consumer (front-core `RegistryTagResolver`) owns the degrade-to-null policy so
 * a resolvable tag with an unreachable RPC still resolves (just without an XMTP
 * target). An empty slot is a clean absence, returned as null here.
 */
import type { Address, PublicClient } from "viem"
import { getAccountData } from "@oxide/l1-contracts"
import { XMTP_KV_KEY } from "@obsidion/core/oxide"
import { verifyXmtpBinding } from "../xmtp/xmtpBinding.js"

export async function readXmtpBinding(
  publicClient: PublicClient,
  account: Address,
  chainId: number,
): Promise<{ xmtpAddress: Address } | null> {
  const value = await getAccountData(publicClient, account, XMTP_KV_KEY)
  if (value === "0x") return null
  return verifyXmtpBinding(value, { account, chainId })
}
