import { useEffect, useState, useSyncExternalStore } from "react"
import { parseAbi, zeroAddress, type Address, type PublicClient } from "viem"
import { Network, REGISTRATION_FEE, REGISTRATION_MIN } from "@obsidion/core/constants"
import type { WebWalletConfig } from "../../config/env"
import { readDepositFee, readFpcFundingCut } from "@obsidion/sdk"
import { registrationSipaImplementation } from "@obsidion/front-core"
import { getOxideTuple, l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { linkIdentity } from "../paylink/linkIdentity"

/**
 * What a fresh NameClaim told the user about their reservation: the deadline and the signed
 * schedule. The claim itself is never persisted (it is re-requestable), but these facts drive copy
 * and the floor after a reload — the pending step's deadline, the deposit rows, the in-wallet
 * reminder — so they live under their own key, one per registration account.
 */
export interface RegistrationTerms {
  /** The registration's L1 account (the pending-record key). */
  account: string
  tag: string
  /** NameClaim deadline, unix seconds. */
  deadline: number
  /** Signed-terms amounts (decimal wei); absent when the claim carried none and the contract's
   *  immutable schedule prices the floor. */
  fee?: string
  minDeposit?: string
  /** The tag price is waived — kept stored (not derived) so pre-terms records stay readable. */
  feeWaived: boolean
  /** A paylink's golden ticket bought this schedule; the link's claim funds the SIPA. */
  paylinkFunded?: boolean
  /** That link, as `linkIdentity` names it: never the fragment, whose secret spends the link. Only
   *  a stashed marker for this link continues the signup, on Home or on the pending step. */
  paylinkId?: string
  /** The last re-sign quoted a schedule the link cannot pay. The link stays this registration's,
   *  and nothing claims it, until a re-sign quotes the waiver again or the registration is
   *  abandoned. */
  paylinkBlocked?: boolean
  /** The deposit seen at the SIPA, base units as a decimal string; the sweep empties the address
   *  so the feed keeps the number from here. */
  depositAmount?: string
}

const TERMS_KEY = "webwallet.registration.terms"
const listeners = new Set<() => void>()

export function saveRegistrationTerms(terms: RegistrationTerms): void {
  localStorage.setItem(TERMS_KEY, JSON.stringify(terms))
  listeners.forEach((fn) => fn())
}

/**
 * The stored quote for one claim, identified by both halves of what it priced. The account alone
 * does not identify it: an OxideAccount is CREATE2-derived from the passkey, so every claim from
 * one device shares an account, and matching on that hands the previous tag's quote to the next
 * tag. A caller that cannot name both gets nothing.
 */
export function loadRegistrationTerms(
  account: string | undefined,
  tag?: string,
): RegistrationTerms | null {
  if (account === undefined) return null
  const raw = localStorage.getItem(TERMS_KEY)
  if (!raw) return null
  try {
    const terms = scrubLinkSecret(JSON.parse(raw) as StoredTerms)
    if (terms.account.toLowerCase() !== account.toLowerCase()) return null
    if (tag !== undefined && terms.tag.toLowerCase() !== tag.toLowerCase()) return null
    return terms
  } catch {
    return null
  }
}

/** A record written while the binding still held the fragment itself. */
type StoredTerms = RegistrationTerms & { paylinkFragment?: string }

/**
 * A stored fragment carries the link's bearer secret, which belongs in the tab's stash and nowhere
 * durable: it is replaced by the link's identity (or dropped when it no longer decodes) and the
 * record rewritten on read.
 */
function scrubLinkSecret(stored: StoredTerms): RegistrationTerms {
  if (stored.paylinkFragment === undefined) return stored
  const { paylinkFragment, ...terms } = stored
  let paylinkId: string | undefined
  try {
    paylinkId = linkIdentity(paylinkFragment)
  } catch {
    paylinkId = undefined
  }
  const scrubbed = { ...terms, ...(paylinkId ? { paylinkId } : {}) }
  localStorage.setItem(TERMS_KEY, JSON.stringify(scrubbed))
  return scrubbed
}

/** Stamp the deposit the L1 watcher saw onto the account's terms (a missing terms record gets a bare one). */
export function recordRegistrationDeposit(account: string, tag: string, amount: bigint): void {
  const terms = loadRegistrationTerms(account, tag) ?? {
    account,
    tag,
    deadline: 0,
    feeWaived: false,
  }
  if (terms.depositAmount === amount.toString()) return
  saveRegistrationTerms({ ...terms, depositAmount: amount.toString() })
}

export function clearRegistrationTerms(): void {
  localStorage.removeItem(TERMS_KEY)
  listeners.forEach((fn) => fn())
}

const subscribeTerms = (onChange: () => void) => {
  listeners.add(onChange)
  return () => {
    listeners.delete(onChange)
  }
}

export function useRegistrationTerms(
  account: string | undefined,
  tag?: string,
): RegistrationTerms | null {
  const raw = useSyncExternalStore(subscribeTerms, () => localStorage.getItem(TERMS_KEY))
  return raw === null ? null : loadRegistrationTerms(account, tag)
}

/**
 * The gross a registration deposit is credited against: the live balance while the address still
 * holds it, else the summed on-chain funding (all tranches), with the stamped terms amount only as
 * the pre-read fallback. A single funding tranche must never stand in for a topped-up total — the
 * credit projection subtracts the fee from this, so a short gross would misreport the credit as the
 * first tranche instead of the whole deposit.
 */
export function registrationDepositGross(
  live: bigint,
  fundedTotal: bigint,
  stamped: bigint,
): bigint {
  if (live > 0n) return live
  return fundedTotal > stamped ? fundedTotal : stamped
}

/** The deposit floor and fee, in the fee token's base units. */
export interface RegistrationAmounts {
  minimum: bigint
  fee: bigint
}

/** The shape both a fresh NameClaim and the stored terms share: the signed schedule, or nothing. */
type SignedSchedule = { fee?: string; minDeposit?: string; reduced?: boolean } | null | undefined

/**
 * A signed quote that prices the tag at nothing. That is a claim server running without a
 * schedule configured, not a free registration, so neither its amounts nor its waiver are usable.
 */
export function termsUnpriced(terms: SignedSchedule): boolean {
  if (terms?.fee === undefined || terms.minDeposit === undefined) return false
  return BigInt(terms.fee) === 0n && BigInt(terms.minDeposit) === 0n
}

/**
 * The tag price is waived. The claim server says so when it marks the schedule `reduced`; a server
 * that does not carry the flag is read by its fee, which every reduced schedule sets below the tag
 * price. The signed fee may still be the registration SIPA sweep (0.5 DAI): the relayer's cut, not
 * the tag, and still part of the deposit.
 */
export function signedTermsWaiveTag(terms: SignedSchedule): boolean {
  if (terms?.fee === undefined) return false
  if (termsUnpriced(terms)) return false
  if (terms.reduced !== undefined) return terms.reduced
  return BigInt(terms.fee) < REGISTRATION_FEE
}

/** Why a ticket signup cannot go on: its quote no longer waives the tag. */
export const PAYLINK_TICKET_REFUSED_MESSAGE =
  "this payment's ticket did not waive the tag price, so the deposit is still the paid schedule"

/**
 * A paylink can fund this registration: the tag is waived and the signed fee clears the relayer's
 * floor. A zero fee never sweeps, so it cannot be paid for by a burn to the SIPA.
 */
export function signedTermsFundableByPaylink(terms: SignedSchedule): boolean {
  return signedTermsWaiveTag(terms) && BigInt(terms!.fee!) > 0n
}

/**
 * What the claim committed to, when it committed to anything usable. Signed amounts outrank the
 * deployment's own schedule, so an unpriced quote has to fall through rather than win at zero.
 */
export function signedRegistrationAmounts(terms: SignedSchedule): RegistrationAmounts | undefined {
  if (terms?.fee === undefined || terms.minDeposit === undefined) return undefined
  if (termsUnpriced(terms)) return undefined
  return { minimum: BigInt(terms.minDeposit), fee: BigInt(terms.fee) }
}

function bigintEnv(raw: string | undefined, fallback: bigint): bigint {
  if (!raw) return fallback
  try {
    return BigInt(raw)
  } catch {
    return fallback
  }
}

/**
 * The quote shown before (or without) a chain read: `VITE_REGISTRATION_MIN` / `VITE_REGISTRATION_FEE`
 * in base units, else `@obsidion/core/constants`. The same two names, in the same units, configure
 * the campaign site's quote, which is how the two stay aligned.
 */
export function quotedRegistrationAmounts(): RegistrationAmounts {
  return {
    minimum: bigintEnv(import.meta.env.VITE_REGISTRATION_MIN, REGISTRATION_MIN),
    fee: bigintEnv(import.meta.env.VITE_REGISTRATION_FEE, REGISTRATION_FEE),
  }
}

/** Where the deposit is sent, for copy: the L1 by name, or the sandbox's local chain. */
export function depositChainLabel(config: WebWalletConfig): string {
  return config.network === Network.SANDBOX ? "the sandbox L1" : config.l1Chain.name
}

const REGISTRY_PARAMS_ABI = parseAbi([
  "function REGISTRATION_MIN() view returns (uint256)",
  "function REGISTRATION_FEE() view returns (uint256)",
])

const REGISTRY_CONTROLLER_ABI = parseAbi([
  "function registrationController() view returns (address)",
])

/**
 * Where the schedule immutables live. The registry names its own controller, so it is the source
 * of truth — a manifest pin can be absent or stale, and staging proved both. A pre-split registry
 * does not answer the call and holds the immutables itself.
 */
export async function scheduleSource(
  config: WebWalletConfig,
  client: PublicClient,
): Promise<Address> {
  const registry = requireTupleField(await getOxideTuple(config), "registry") as Address
  try {
    const controller = await client.readContract({
      address: registry,
      abi: REGISTRY_CONTROLLER_ABI,
      functionName: "registrationController",
    })
    if (controller && controller !== zeroAddress) return controller
  } catch {
    // Pre-split registry: it holds the immutables itself.
  }
  return registry
}

const BENEFICIARY_ABI = parseAbi([
  "function beneficiaries(uint256) view returns (address)",
  "function nextBeneficiaryId() view returns (uint256)",
])

/**
 * The fee beneficiary a registration commits to, by address: the intent commits the funder itself
 * and the sweep pays exactly that funder. The configured id is per-deployment:
 * `RegistrationController` seeds only id 0 at construction and every later one needs an explicit
 * `addBeneficiary`, so a baked-in id can name an entry a given deployment never allowlisted — and
 * the sweep then reverts permanently, after the user has already deposited. Prefer the configured
 * id's address when the chain has it, else the newest allowlisted one; with none the registration
 * cannot be priced.
 */
export async function resolveBeneficiary(
  config: WebWalletConfig,
  preferred: number,
): Promise<Address> {
  const client = l1PublicClient(config)
  const source = await scheduleSource(config, client)
  const read = (fn: "beneficiaries" | "nextBeneficiaryId", args?: readonly [bigint]) =>
    client.readContract({
      address: source,
      abi: BENEFICIARY_ABI,
      functionName: fn,
      args: args as never,
    })
  const at = (await read("beneficiaries", [BigInt(preferred)])) as Address
  if (at && at !== zeroAddress) return at
  const next = (await read("nextBeneficiaryId")) as bigint
  if (next > 0n) {
    const newest = (await read("beneficiaries", [next - 1n])) as Address
    if (newest && newest !== zeroAddress) return newest
  }
  throw new Error(
    "the registration controller allowlists no fee beneficiary, so a registration cannot be priced",
  )
}

/** The deployment's on-chain default schedule, the amounts a terms-less deposit must cover. */
export async function readRegistrationAmounts(
  config: WebWalletConfig,
): Promise<RegistrationAmounts> {
  const client = l1PublicClient(config)
  const address = await scheduleSource(config, client)
  const [minimum, fee] = await Promise.all([
    client.readContract({ address, abi: REGISTRY_PARAMS_ABI, functionName: "REGISTRATION_MIN" }),
    client.readContract({ address, abi: REGISTRY_PARAMS_ABI, functionName: "REGISTRATION_FEE" }),
  ])
  return { minimum, fee }
}

/**
 * The amounts to show. The quote shows immediately; the registry's immutables are what a deposit
 * must actually cover, so a configured (non-zero) deployment wins once read, and a quote that
 * disagrees with it is flagged as a config bug. A deployment left at zero (sandbox) keeps the quote.
 */
export function useRegistrationAmounts(
  config: WebWalletConfig,
  enabled = true,
): RegistrationAmounts {
  const [amounts, setAmounts] = useState<RegistrationAmounts>(quotedRegistrationAmounts)
  useEffect(() => {
    if (!enabled) return
    let live = true
    readRegistrationAmounts(config)
      .then((read) => {
        if (read.minimum === 0n && read.fee === 0n) return
        const quote = quotedRegistrationAmounts()
        if (read.minimum !== quote.minimum || read.fee !== quote.fee) {
          console.warn(
            `registration amounts on-chain (min ${read.minimum}, fee ${read.fee}) differ from ` +
              `the quote (min ${quote.minimum}, fee ${quote.fee}); update VITE_REGISTRATION_* / ` +
              "@obsidion/core constants (and the campaign's mirror) to match the deployment",
          )
        }
        if (live) setAmounts(read)
      })
      .catch((err) => console.warn("registration amounts read failed; showing defaults", err))
    return () => {
      live = false
    }
    // Keyed on the deployment, not the config object: callers may build it per render.
  }, [enabled, config.network, config.l1RpcUrl])
  return amounts
}

/** Sweep costs besides the registration fee. */
export interface SweepDeductions {
  /** Registration SIPA deposit fee. Only applies when larger than the registration fee. */
  skim: bigint
  /** `OxidePortal.FPC_FUNDING_CUT` taken off every credited deposit. */
  fpcCut: bigint
}

/** Projected L2 credit. Undefined until deductions are known so the row never shrinks as reads land. */
export function registrationDepositCredit(input: {
  gross: bigint
  quotedTotal: bigint
  feeOwed: bigint
  deductions: SweepDeductions | undefined
}): bigint | undefined {
  const { gross, quotedTotal, feeOwed, deductions } = input
  if (quotedTotal <= 0n || gross < quotedTotal) return gross
  if (deductions === undefined) return undefined
  const { skim, fpcCut } = deductions
  const total = (feeOwed > skim ? feeOwed : skim) + fpcCut
  return gross > total ? gross - total : gross
}

/** Registration SIPA deposit fee and portal FPC cut for this deployment; undefined until read. */
export function useSweepDeductions(
  config: WebWalletConfig,
  enabled: boolean,
): SweepDeductions | undefined {
  const [deductions, setDeductions] = useState<SweepDeductions>()
  useEffect(() => {
    if (!enabled) return
    let live = true
    const publicClient = l1PublicClient(config)
    getOxideTuple(config)
      .then((tuple) =>
        Promise.all([
          registrationSipaImplementation(
            publicClient,
            requireTupleField(tuple, "sipaFactory") as Address,
            requireTupleField(tuple, "pool") as Address,
          ).then((implementation) => readDepositFee(publicClient, implementation)),
          readFpcFundingCut(publicClient, requireTupleField(tuple, "portal") as Address),
        ]),
      )
      .then(([skim, fpcCut]) => {
        if (live) setDeductions({ skim, fpcCut })
      })
      .catch((err) => console.warn("sweep deductions read failed", err))
    return () => {
      live = false
    }
  }, [enabled, config.network, config.l1RpcUrl])
  return deductions
}

/** "3 days", "5 hours", "40 minutes" left until `deadlineMs`, or "" once it has passed. */
export function formatRemaining(deadlineMs: number, nowMs: number): string {
  const left = deadlineMs - nowMs
  if (left <= 0) return ""
  const minutes = Math.ceil(left / 60_000)
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`
  const hours = Math.round(left / 3_600_000)
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"}`
  const days = Math.round(left / 86_400_000)
  return `${days} day${days === 1 ? "" : "s"}`
}
