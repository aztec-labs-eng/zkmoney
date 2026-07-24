/**
 * Web glue for the ClaimFPC-sponsored DIRECT paylink rail. The sponsored
 * create/claim/view orchestration now lives in the shared `PaylinkService`
 * (converged with mobile); this module only supplies the web/sandbox-specific
 * inputs: the `PaylinkSponsorContext` (ClaimFPC address+artifact + per-chain-day
 * sponsor index), the localStorage-parked funding-deposit redemption, and the
 * amount/link formatting. Screens build `PaylinkService` from the shared
 * front-core contexts and call these helpers.
 */
import { Fr } from "@aztec/aztec.js/fields"
import { Contract } from "@aztec/aztec.js/contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import {
  PaylinkService,
  ContractService,
  encodePaylinkInline,
  decodePaylinkInline,
  type ObsidionAccount,
  type ObsidionWallet,
  type PaylinkParams,
  type PaylinkSponsorContext,
  type TeeSigner,
  type TokenService,
} from "@obsidion/sdk"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import claimFpcJson from "../../../../contracts/src/artifacts/target/claim_fpc/claim_fpc-ClaimFPC.json"
import type { WebWalletConfig } from "../../config/env"
import type { CreateStage, PaymentLink } from "./types"

const DECIMALS = 18n
const CLAIM_WINDOW_SECONDS = 30n * 86400n
const PENDING_DEPOSITS_KEY = "webwallet.pendingDeposits"

export interface SponsoredPaylinkDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  tokenService: TokenService
  contractService: ContractService
  teeSigner: TeeSigner
  config: WebWalletConfig
}

interface PendingDeposit {
  leafIndex: string
  amount: string
  recipient: string
  messageSecret: string
}

function toWei(display: string): bigint {
  const [whole, frac = ""] = display.split(".")
  return BigInt((whole || "0") + frac.padEnd(Number(DECIMALS), "0").slice(0, Number(DECIMALS)))
}

function toDisplay(wei: bigint): string {
  const unit = 10n ** DECIMALS
  const cents = (wei * 100n) / unit
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`
}

function service(deps: SponsoredPaylinkDeps): PaylinkService {
  return new PaylinkService(
    deps.wallet,
    deps.account,
    deps.tokenService,
    deps.contractService,
    undefined,
    deps.teeSigner,
  )
}

/** ClaimFPC address (local registry) + artifact + the per-chain-day sponsor index. */
async function sponsorContext(deps: SponsoredPaylinkDeps): Promise<PaylinkSponsorContext> {
  const { version } = await fetch(`${deps.config.registryUrl}/addresses/latest.json`).then((r) =>
    r.json(),
  )
  const file = await fetch(`${deps.config.registryUrl}/addresses/${version}.json`).then((r) =>
    r.json(),
  )
  const addr = file?.[version]?.claimFpc?.address?.sandbox
  if (!addr) throw new Error("claimFpc has no sandbox address — run sandbox:deploy-claim-fpc")
  return {
    fpcAddress: AztecAddress.fromStringUnsafe(addr),
    fpcArtifact: loadContractArtifact(claimFpcJson as unknown as NoirCompiledContract),
    // Per-chain-day sponsor index the FPC nullifies on (user, date, txIndex).
    resolveTxIndex: (date) => {
      const key = `webwallet.fpc.txindex.${date}`
      const n = Number(localStorage.getItem(key) ?? "0")
      localStorage.setItem(key, String(n + 1))
      return n
    },
  }
}

/**
 * Redeem funding deposits parked in localStorage by `pnpm sandbox:fund-asserted`
 * (STORE PARAMS): `store_unclaimed_deposit` is a free utility sim in this PXE;
 * the create tx then claims the deposit lazily.
 */
async function redeemPendingDeposits(deps: SponsoredPaylinkDeps): Promise<void> {
  let pending: PendingDeposit[]
  try {
    pending = JSON.parse(localStorage.getItem(PENDING_DEPOSITS_KEY) ?? "[]")
  } catch {
    return
  }
  if (!Array.isArray(pending) || pending.length === 0) return
  const token = await deps.tokenService.getTokenContract()
  const user = deps.account.getAddress()
  const remaining: PendingDeposit[] = []
  for (const dep of pending) {
    try {
      await token.methods.store_unclaimed_deposit!(
        new Fr(BigInt(dep.leafIndex)),
        BigInt(dep.amount),
        AztecAddress.fromStringUnsafe(dep.recipient),
        { message_secret: Fr.fromHexString(dep.messageSecret) },
      ).simulate({ from: user })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (!/already|dedup/i.test(msg)) remaining.push(dep)
    }
  }
  localStorage.setItem(PENDING_DEPOSITS_KEY, JSON.stringify(remaining))
}

/** Create a ClaimFPC-sponsored DIRECT paylink; returns the self-contained share link. */
export async function createSponsoredLink(
  deps: SponsoredPaylinkDeps,
  amountDisplay: string,
  onStage?: (stage: CreateStage) => void,
): Promise<PaymentLink> {
  onStage?.("building")
  const svc = service(deps)
  const sponsor = await sponsorContext(deps)
  await redeemPendingDeposits(deps)

  const wei = toWei(amountDisplay)
  const block = await deps.wallet.node.getBlock("latest" as never)
  if (!block) throw new Error("no L2 block — is the node running?")
  const until = block.header.globalVariables.timestamp + CLAIM_WINDOW_SECONDS

  // createSponsoredPaylink runs sign → prove → submit in one call; emit a coarse
  // proving marker around it (the fine-grained sheet is the passkey prompt itself).
  onStage?.("proving")
  const params = await svc.createSponsoredPaylink(
    { amount: wei, token: deps.tokenService.tokenAddress, until_claimable: until },
    sponsor,
  )
  onStage?.("submitting")
  const fragment = encodePaylinkInline(params)
  return {
    id: params.initHash.toString().slice(2, 10),
    url: `${location.origin}/link#${fragment}`,
    fragment,
    amount: toDisplay(wei),
    status: "unclaimed",
    createdAt: Date.now(),
  }
}

/** Sponsored claim of a DIRECT paylink, paying out to the active account. */
export async function claimSponsoredLink(
  deps: SponsoredPaylinkDeps,
  fragment: string,
  onStage?: (stage: CreateStage) => void,
): Promise<void> {
  onStage?.("building")
  const svc = service(deps)
  const sponsor = await sponsorContext(deps)
  onStage?.("proving")
  await svc.claimSponsoredPaylink(decodePaylinkInline(fragment), sponsor)
  onStage?.("submitting")
}

/** Decode a link fragment into its display shape — no wallet needed (a
 *  not-yet-onboarded visitor can still see the amount). Status is unknown. */
export function decodeLink(fragment: string): PaymentLink {
  const params = decodePaylinkInline(fragment)
  return {
    id: fragment.slice(0, 8),
    url: `${location.origin}/link#${fragment}`,
    fragment,
    amount: toDisplay(params.amount),
    status: "unclaimed",
    createdAt: 0,
  }
}

/** Decode a link + read its on-chain status (claimed = escrow note nullified). */
export async function viewLink(deps: SponsoredPaylinkDeps, fragment: string): Promise<PaymentLink> {
  const params = decodePaylinkInline(fragment)
  const link = decodeLink(fragment)
  try {
    await service(deps).sync_note(
      params.paylinkType as never,
      params.secret,
      params.initHash,
      params.taggingPublicKey,
      deps.account,
    )
    return link
  } catch {
    return { ...link, status: "claimed" }
  }
}
