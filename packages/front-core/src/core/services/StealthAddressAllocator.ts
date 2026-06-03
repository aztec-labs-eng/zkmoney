/**
 * StealthAddressAllocator — picks the next fresh ODD deposit nonce for an owner,
 * gateway-free, by deriving candidate addresses locally and checking L1 state.
 *
 * The client owns the odd nonce partition; the gateway owns even (CCIP). The
 * allocator scans odd nonces `k, k+2, …` from a local hint, deriving each
 * candidate via the canonical `deriveStealthDepositAddress` (so the address is
 * byte-identical to what the gateway would derive), and returns the first
 * address that is UNUSED on L1.
 *
 * "Used" = has contract code (the StealthDeposit was deployed on a prior sweep —
 * permanent, no selfdestruct) OR holds a positive ERC20 balance. Native-ETH-only
 * funding is intentionally NOT treated as used (the sweep path only moves the
 * configured ERC20; ETH at a stealth address is already stranded today).
 *
 * The on-chain scan is authoritative; the persisted counter is only a hint for
 * restart performance. Reinstall / second-device recovery falls out for free:
 * reset the hint (or start at 1) and the scan re-discovers used nonces from L1
 * state. An RPC error is never read as "unused" — it propagates and the hint is
 * left unadvanced, so a transient failure cannot burn or skip a nonce.
 */

import { deriveStealthDepositAddress } from "@obsidion/sdk"
import type { StealthDepositDerivation } from "@obsidion/sdk"
import type { Address, Hex } from "viem"

import type { IStorageAdapter } from "../storages/adapter.js"

/** The user's persistent stealth keys needed to derive their deposit addresses. */
export interface StealthUserKeys {
  spendingPublicKey: Hex
  l2Address: string
  viewingKeyNodeXpriv: string
  refundBasePublicKey: Hex
}

/** Deployment/config values bound into derivation — must equal the gateway's. */
export interface StealthDerivationConfig {
  factory: Address
  token: Address
  portal: Address
  chainId: bigint
  bytecode: Hex
}

/** Per-tag advisory counter persistence. The scan is authoritative; this only
 *  speeds up the common (no-reinstall) case. */
export interface StealthNonceHintStore {
  get(tag: string): Promise<bigint | null>
  set(tag: string, nonce: bigint): Promise<void>
}

/** L1 usage check for a candidate address. */
export interface L1AddressUsageProbe {
  /** True if the address has contract code OR a positive ERC20 balance. Must
   *  THROW (not return false) on RPC failure so the caller fails closed. */
  isUsed(address: Address): Promise<boolean>
}

export interface AllocatedStealthAddress {
  /** The chosen odd nonce. */
  nonce: bigint
  /** Full derivation for the chosen nonce (depositAddress + all sweep fields). */
  derivation: StealthDepositDerivation
}

export const DEFAULT_LOOKAHEAD_CAP = 20

/** Thrown when no unused odd nonce is found within the lookahead cap. Retriable
 *  (a wider scan or a later retry may succeed); never silently returns a used
 *  address. */
export class StealthAllocationLookaheadError extends Error {
  constructor(
    readonly tag: string,
    readonly cap: number,
  ) {
    super(`no unused odd stealth nonce for "${tag}" within lookahead cap ${cap}`)
    this.name = "StealthAllocationLookaheadError"
  }
}

export class StealthAddressAllocator {
  private readonly probe: L1AddressUsageProbe
  private readonly config: StealthDerivationConfig
  private readonly hintStore: StealthNonceHintStore
  private readonly lookaheadCap: number

  constructor(deps: {
    probe: L1AddressUsageProbe
    config: StealthDerivationConfig
    hintStore: StealthNonceHintStore
    lookaheadCap?: number
  }) {
    this.probe = deps.probe
    this.config = deps.config
    this.hintStore = deps.hintStore
    this.lookaheadCap = deps.lookaheadCap ?? DEFAULT_LOOKAHEAD_CAP
  }

  /**
   * Allocate the next fresh odd nonce + its derivation for a tag. Starts from the
   * persisted hint (or 1), scanning odd nonces until an unused one is found. The
   * derivation always uses the deterministic ephemeral path (never the random
   * fallback) because `deriveStealthDepositAddress` always supplies the viewing
   * key node — re-derivation is therefore stable across calls and devices.
   */
  async allocate(tag: string, userKeys: StealthUserKeys): Promise<AllocatedStealthAddress> {
    const hint = await this.hintStore.get(tag)
    let nonce = hint != null && hint > 0n ? hint : 1n
    if (nonce % 2n === 0n) nonce += 1n // odd partition only

    // TODO(perf): this scan is fully sequential — each iteration awaits getCode
    // then balanceOf, so a deep scan is up to ~2*lookaheadCap serial RPC round-
    // trips (painful on mobile). Batch a WINDOW of candidates per round-trip:
    // issue getCode + balanceOf for [nonce, nonce+2, … nonce+2*(W-1)] in parallel
    // and let the public client's `http(..., { batch: true })` transport coalesce
    // them into ~1 HTTP request, then pick the first unused in nonce order. (NOT
    // Multicall3: it can't aggregate eth_getCode, and isn't deployed on the sandbox
    // Anvil — plain JSON-RPC batching covers both signals with no on-chain dep.)
    //
    // The lookahead is RESUMABLE (see the post-loop hint persist): on window
    // exhaustion the frontier is saved so a heavy-user reinstall walks forward
    // across calls instead of restarting at 1 and getting permanently stuck.
    // Today's sequential first-hit is fine for the common case (hint at the
    // frontier → 1-2 probes); the perf TODO only matters for deep scans.
    for (let i = 0; i < this.lookaheadCap; i++) {
      const derivation = deriveStealthDepositAddress({
        spendingPublicKey: userKeys.spendingPublicKey,
        l2Address: userKeys.l2Address,
        viewingKeyNodeXpriv: userKeys.viewingKeyNodeXpriv,
        refundBasePublicKey: userKeys.refundBasePublicKey,
        nonce,
        chainId: this.config.chainId,
        factory: this.config.factory,
        token: this.config.token,
        portal: this.config.portal,
        bytecode: this.config.bytecode,
      })

      // Propagates on RPC error — fail closed, hint not advanced.
      const used = await this.probe.isUsed(derivation.depositAddress)
      if (!used) {
        await this.hintStore.set(tag, nonce)
        return { nonce, derivation }
      }

      nonce += 2n
    }

    // Window exhausted: every probed nonce was definitively USED. (An RPC error
    // throws above with the hint untouched — that path is NOT reached here.)
    // Persist the frontier so a retry resumes scanning from here instead of
    // restarting at 1 and re-probing the same used nonces forever. "Used" is
    // permanent (a deployed StealthDeposit never selfdestructs), so advancing the
    // hint past the exhausted window can never skip a reusable nonce.
    await this.hintStore.set(tag, nonce)
    throw new StealthAllocationLookaheadError(tag, this.lookaheadCap)
  }
}

// ── viem-backed probe ────────────────────────────────────────────────────────

const BALANCE_OF_ABI = [
  {
    name: "balanceOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const

/** The subset of a viem PublicClient the probe needs. */
export interface AddressUsagePublicClient {
  getCode(args: { address: Address }): Promise<Hex | undefined>
  readContract(args: {
    address: Address
    abi: typeof BALANCE_OF_ABI
    functionName: "balanceOf"
    args: readonly [Address]
  }): Promise<bigint>
}

/**
 * Build an {@link L1AddressUsageProbe} from a viem public client + the ERC20
 * token address. `getCode`/`readContract` errors propagate so the allocator
 * fails closed.
 */
export function createViemAddressUsageProbe(
  client: AddressUsagePublicClient,
  token: Address,
): L1AddressUsageProbe {
  return {
    async isUsed(address: Address): Promise<boolean> {
      const code = await client.getCode({ address })
      if (code && code !== "0x") return true
      const balance = await client.readContract({
        address: token,
        abi: BALANCE_OF_ABI,
        functionName: "balanceOf",
        args: [address],
      })
      return balance > 0n
    },
  }
}

// ── IStorageAdapter-backed hint store ────────────────────────────────────────

/**
 * Back the per-tag nonce hint with an {@link IStorageAdapter} (e.g. mobile
 * AsyncStorage). Stores the odd nonce as a decimal string under
 * `${keyPrefix}${tag}`.
 */
export function createStorageNonceHintStore(
  storage: IStorageAdapter,
  keyPrefix = "stealth-nonce-hint:",
): StealthNonceHintStore {
  return {
    async get(tag: string): Promise<bigint | null> {
      const raw = await storage.getItem(keyPrefix + tag)
      if (raw == null || !/^\d+$/.test(raw)) return null
      return BigInt(raw)
    },
    async set(tag: string, nonce: bigint): Promise<void> {
      await storage.setItem(keyPrefix + tag, nonce.toString())
    },
  }
}
