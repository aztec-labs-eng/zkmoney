/**
 * Sponsored-op preflight for FPC funding (oxide's fpc_funding.md): before any ClaimFPC-sponsored
 * batch, check whether the FPC itself is running out of Fee Juice; when low, find the oldest
 * pending Fee Juice Portal deposit addressed to it (the L1 FPCFunder's swapped skim proceeds) and
 * send the sponsored `claim_fee_juice` transaction that refuels it. Strictly fire-and-forget: the
 * user's own operation must never block on — or fail because of — the top-up.
 *
 * The top-up rides the `sponsor` entrypoint, spending one of the current user's daily
 * SubscriptionNote uses. The note chain serializes a user's sponsored txs, so the send is DELAYED
 * past the triggering operation's own proving window — a lost note race merely fails the top-up
 * (benign; retried on a later sponsored op), but racing deliberately would fail user ops.
 */
import { NO_FROM } from "@aztec/aztec.js/account"
import { createPublicClient, type Address, type PublicClient } from "viem"
import {
  buildFpcTopUpTx,
  findPendingFeeJuiceDeposit,
  hasClaimFpcSubscription,
  isFpcBalanceLow,
  registerSponsorFpc,
} from "@obsidion/sdk"
import { getConfig, l1Transport } from "../../config/env"
import type { SponsorLegDeps } from "../onboarding/accountSetup"

/**
 * Claim when the FPC's balance drops below ~20x the observed per-tx sponsorship cost
 * (fpc_funding.md: gives the claim tx runway to land before the FPC actually runs dry). Observed
 * cost: a sponsored batch declares ~0.5–1.5M mana and testnet's base fee is ~2e12 fj per mana
 * (claimFpcConfig.ts, 2026-08), so a sponsored tx costs on the order of 2e18 fj.
 */
const OBSERVED_SPONSORED_TX_COST_FJ = 2n * 10n ** 18n
export const FPC_TOP_UP_THRESHOLD_FJ = 20n * OBSERVED_SPONSORED_TX_COST_FJ

/** One balance check per interval per page load — the trigger runs on every sponsored op. */
const CHECK_INTERVAL_MS = 10 * 60 * 1000

/** Send delay: let the triggering user op consume (and re-insert) the SubscriptionNote first. */
const SEND_DELAY_MS = 45_000

/**
 * Leaf-index cursor: L1 cannot tell a claimed deposit from an unclaimed one (the nullifier is
 * L2-private), so the scan walks oldest-first and this cursor advances past deposits whose claim
 * landed or failed as already-claimed. localStorage so a reload does not re-chase old messages.
 */
const LEAF_CURSOR_KEY = "webwallet.fpcTopUp.leafCursor"

const readCursor = (): bigint | undefined => {
  try {
    const raw = localStorage.getItem(LEAF_CURSOR_KEY)
    return raw ? BigInt(raw) : undefined
  } catch {
    return undefined
  }
}

const writeCursor = (leafIndex: bigint): void => {
  try {
    localStorage.setItem(LEAF_CURSOR_KEY, leafIndex.toString())
  } catch {
    // Cursor is an optimization only — without it the next scan re-finds the same deposit and
    // fails benignly on the consumed message.
  }
}

let lastCheckAt = 0
let inflight = false

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Fire-and-forget FPC top-up preflight. Call on the sponsored-op path (accountSetup's
 * `subscribeContext` does); returns immediately, logs instead of throwing.
 */
export function preflightFpcTopUp(deps: SponsorLegDeps): void {
  const now = Date.now()
  if (inflight || now - lastCheckAt < CHECK_INTERVAL_MS) return
  lastCheckAt = now
  inflight = true
  runTopUp(deps)
    .catch((err) => {
      // Includes the benign already-claimed / lost-note-race failures; the next interval retries.
      console.warn("[fpcTopUp] top-up attempt failed (benign unless persistent):", err)
    })
    .finally(() => {
      inflight = false
    })
}

async function runTopUp(deps: SponsorLegDeps): Promise<void> {
  const { wallet, account, fpcAddress, fpcArtifact } = deps

  if (!(await isFpcBalanceLow(wallet.node, fpcAddress, FPC_TOP_UP_THRESHOLD_FJ))) return

  const portal = (await wallet.node.getNodeInfo()).l1ContractAddresses.feeJuicePortalAddress
  if (!portal || portal.isZero()) return

  const publicClient = createPublicClient({ transport: l1Transport(getConfig()) }) as PublicClient
  const deposit = await findPendingFeeJuiceDeposit(
    publicClient,
    portal.toString() as Address,
    fpcAddress,
    { afterLeafIndex: readCursor() },
  )
  if (!deposit) {
    console.info("[fpcTopUp] FPC balance low but no pending Fee Juice Portal deposit found")
    return
  }

  // The PXE has to hold the FPC to read its subscription utility and execute its entrypoint.
  await registerSponsorFpc(wallet, { fpcAddress, fpcArtifact })

  // The top-up is a `sponsor` batch: only a subscribed user can carry it. An unsubscribed user's
  // own op is a `subscribe_with_name_claim` — never pad that first tx with maintenance.
  const user = account.getAddress()
  if (!(await hasClaimFpcSubscription(wallet, fpcAddress, fpcArtifact, user))) return

  console.info(
    `[fpcTopUp] FPC ${fpcAddress.toString()} low on Fee Juice — claiming portal deposit ` +
      `leafIndex=${deposit.leafIndex} amount=${deposit.amount}`,
  )
  await sleep(SEND_DELAY_MS)

  const { payload, fee } = await buildFpcTopUpTx({
    fpcAddress,
    fpcArtifact,
    user,
    amount: deposit.amount,
    messageLeafIndex: deposit.leafIndex,
  })
  try {
    await wallet.sendTx(payload, {
      from: NO_FROM,
      additionalScopes: [fpcAddress, user],
      fee,
    })
    writeCursor(deposit.leafIndex)
    console.info(`[fpcTopUp] top-up landed — leafIndex=${deposit.leafIndex} claimed`)
  } catch (err) {
    // An already-consumed message surfaces as a nullifier/membership failure: someone (another
    // wallet, or an earlier attempt) claimed it first. Advance the cursor so the next scan moves
    // on; any other failure keeps the cursor for a straight retry.
    const message = err instanceof Error ? err.message : String(err)
    if (/nullifier|already|not found|no non-nullified/i.test(message)) {
      writeCursor(deposit.leafIndex)
    }
    throw err
  }
}
