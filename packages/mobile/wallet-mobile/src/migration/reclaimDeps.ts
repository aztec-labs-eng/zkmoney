/**
 * Device wiring for the SIPA reclaim leg (plan U5) — assembles the real
 * `ReclaimViaSipaDeps` from the canonical (v5) band's resolver, the deposit store,
 * and a stealth-EOA viem client. Kept out of MigrationMount so the assembly is one
 * self-contained factory; the orchestration + idempotency logic live in
 * `reclaimViaSipa.ts` (unit-tested there).
 *
 * All canonical-side: `resolveSipaAddress` is a v5-band CCIP read, the ERC20 transfer
 * moves the realm-agnostic shared token, the store is front-core. No v4 realm, no
 * ambient-toolchain flip.
 */
import { createWalletClient, formatUnits, http, parseAbi, type Address, type Chain, type Hex, type PublicClient } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { SIPADepositStore } from "@obsidion/front-core"
import { resolveSipaAddress } from "@obsidion/sdk"
import { deriveStealthKey } from "../platform/oxide/oxideAccountKeys"
import { RECLAIM_WALLET_MARKER, type ReclaimViaSipaDeps } from "./reclaimViaSipa"

const ERC20_ABI = parseAbi([
  "function transfer(address to, uint256 amount) returns (bool)",
  "function balanceOf(address owner) view returns (uint256)",
])

export interface ReclaimDepsPrimitives {
  /** The user's own tag (label of `<tag>.<ensDomain>`). */
  userTag: string
  /** The v5 account address (string) — the deposit recipient and the reconcile marker. */
  v5Account: string
  /** The account master secret (Fr), used to derive the stealth EOA. */
  getSecretKey: () => Promise<{ toString(): string } | undefined>
  /** The canonical oxide manifest URL + version (config's OXIDE_ENV_OVERRIDE). */
  manifestUrl: string
  manifestVersion: string
  /** CCIP-capable L1 read client for the resolve. */
  publicClient: PublicClient
  /** L1 chain + RPC for the stealth-EOA write client. */
  chain: Chain
  l1RpcUrl: string
  /** Display decimals for the shared token (6, USDC). */
  tokenDecimals: number
  /** The deposit store singleton. */
  store: SIPADepositStore
}

/** Load + validate the canonical oxide tuple (registry, ensDomain, token). */
async function loadCanonicalTuple(p: ReclaimDepsPrimitives): Promise<OxideEnvTuple> {
  const manifest = await (await fetch(p.manifestUrl)).json()
  const { tuple } = extractOxideEnvTuple(manifest, p.manifestVersion)
  if (!tuple.registry || !tuple.ensDomain || !tuple.token) {
    throw new Error("v5 reclaim: canonical tuple missing registry/ensDomain/token")
  }
  return tuple
}

/** The stealth EOA key + address (the reclaim sender), derived from the master secret. */
async function stealthEoa(p: ReclaimDepsPrimitives): Promise<{ key: Hex; address: Address }> {
  const secret = await p.getSecretKey()
  if (!secret) throw new Error("v5 reclaim: master secret unavailable")
  const key = `0x${deriveStealthKey(secret).scalar.toString(16).padStart(64, "0")}` as Hex
  return { key, address: privateKeyToAccount(key).address }
}

export function makeReclaimViaSipaDeps(p: ReclaimDepsPrimitives): ReclaimViaSipaDeps {
  return {
    async resolveOwnSipaAddress() {
      const tuple = await loadCanonicalTuple(p)
      const name = `${p.userTag}.${tuple.ensDomain}`
      return resolveSipaAddress(p.publicClient as never, tuple.registry as Address, name)
    },

    // Chain-derived reconcile: the reclaim transfer empties the stealth EOA of the exited token,
    // so "already sent" == the EOA no longer holds it. Can't be poisoned by a failed transfer.
    async reclaimAlreadySent() {
      const tuple = await loadCanonicalTuple(p)
      const { address: sender } = await stealthEoa(p)
      const balance = await p.publicClient.readContract({
        address: tuple.token as Address,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [sender],
      })
      return balance === 0n
    },

    async seedDepositRecord(sipaAddress, amount) {
      const { address: sender } = await stealthEoa(p)
      const tuple = await loadCanonicalTuple(p)
      await p.store.upsert(
        sipaAddress as Address,
        { phase: "broadcast", walletName: RECLAIM_WALLET_MARKER, walletAddress: sender },
        {
          recipientL2Address: p.v5Account,
          // The resolver holds the message_secret until broadcast; discovery fills it in.
          messageSecret: "",
          recipientHash: "",
          recoveryAddress: "",
          l1ChainId: p.chain.id,
          amount: formatUnits(BigInt(amount), p.tokenDecimals),
          tokenSymbol: "USDC",
          startTime: Date.now(),
          resolvedName: `${p.userTag}.${tuple.ensDomain}`,
          tokenAddress: tuple.token as Address,
        },
      )
    },

    async transferFromStealthEoa(to, amount) {
      const { key } = await stealthEoa(p)
      const tuple = await loadCanonicalTuple(p)
      const walletClient = createWalletClient({
        account: privateKeyToAccount(key),
        chain: p.chain,
        transport: http(p.l1RpcUrl),
      })
      return walletClient.writeContract({
        address: tuple.token as Address,
        abi: ERC20_ABI,
        functionName: "transfer",
        args: [to as Address, BigInt(amount)],
      })
    },
  }
}
