/**
 * The account's ways to get paid: saving the next version of its pay-details record, announced in one
 * sponsored tx under the key its master secret derives, and the reference a request carries to it.
 * No passkey is asked for.
 */
import { bytesToHex } from "viem"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  encodePayDetails,
  payDetailsLinkKey,
  readPayDetails,
  type PayDetails,
  type PayDetailsRef,
} from "@obsidion/front-core"
import { linkRecordPayloads, LinkKind, type LinkKey } from "@obsidion/sdk"
import { runOperation } from "../operations/operations"
import type { ClaimSponsorDeps } from "../registration/claimSponsorship"
import { signerKitOf, type Session } from "../../session/session"
import { announceLink } from "./shortRequestLink"
import copy from "./payDetailsSave.copy"

/** The key the account's record is signed and found by; only its master secret derives it. */
async function accountKey(session: Pick<Session, "auth">): Promise<LinkKey> {
  const secret = await session.auth.getSecretKey()
  if (!secret) throw new WalletError("wallet.notReady", "no master secret")
  return payDetailsLinkKey(secret)
}

/**
 * What a request showing `ways` carries: the record's seed and those of its methods still saved,
 * every one when `ways` is unset. Undefined when that leaves none.
 */
export async function payDetailsRef(
  session: Pick<Session, "auth" | "payDetails">,
  ways: readonly number[] | undefined,
): Promise<PayDetailsRef | undefined> {
  const store = session.payDetails
  if (!store) return undefined
  await store.ready
  const saved = store.view.get().records[0]?.methods ?? []
  const methods = saved.map((m) => m.id).filter((id) => !ways || ways.includes(id))
  if (methods.length === 0) return undefined
  const { seed } = await accountKey(session)
  return { seed: bytesToHex(seed), methods }
}

/**
 * Publishes `details` as the account's next version: one past the newest this device or the chain
 * holds, so readers never keep an older one. Resolves once the Store holds them; the send goes on as
 * the record's Operation, and the bell reports how it ends.
 */
export async function savePayDetails(
  session: Pick<Session, "operations" | "page" | "payDetails" | "auth">,
  deps: ClaimSponsorDeps,
  details: PayDetails,
): Promise<void> {
  const store = session.payDetails
  if (!store) throw new WalletError("wallet.notReady", "a visitor has no pay details")
  const key = await accountKey(session)
  const bytes = encodePayDetails(details)
  const found = await readPayDetails(deps.wallet.node, deps.contractService, key.seed)
  const stored = store.view.get().records[0]
  const version = Math.max(found?.version ?? 0, stored?.version ?? 0) + 1
  const payloads = linkRecordPayloads({ version, bytes })
  const operationId = `pay-details_${version}_${crypto.randomUUID()}`
  await store.apply({ type: "saved", version, operationId, ...details })
  const { operations } = session
  void bestEffort(
    "unknown",
    runOperation(
      session,
      { operationId, flow: "pay-details", summary: copy.summary },
      async (op) => {
        await operations.apply(operationId, { type: "handedOff", at: Date.now() })
        await announceLink(deps, LinkKind.PayDetails, key, payloads, op)
      },
    ),
  )
}

/** Saves `details` from a screen: the account's signer, once ready, sends them. */
export async function saveWaysToGetPaid(session: Session, details: PayDetails): Promise<void> {
  const kit = await signerKitOf(session)
  await savePayDetails(session, { session, ...kit }, details)
}
