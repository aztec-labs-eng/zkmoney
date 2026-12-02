/**
 * The account's other ways to get paid: publishing the next version of its pay-details record in one
 * sponsored tx under the key its master secret derives, reading it back on a new device, and the
 * reference a request or a split carries to it. No passkey is asked for.
 */
import { bytesToHex, hexToBytes, type Hex } from "viem"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  encodePayDetails,
  payDetailsLinkKey,
  readPayDetails,
  signerKitOf,
  task,
  type FoundPayDetails,
  type PayDetails,
  type PayDetailsRef,
  type PayDetailsStore,
  type QueryFactory,
  type RegistrationSeedStores,
  type Service,
  type Task,
} from "@obsidion/front-core/headless"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import {
  bundledLinkLocator,
  linkRecordPayloads,
  LinkKind,
  type LinkKey,
  type LinkLocatorClasses,
} from "@obsidion/sdk"
import { flowCancelled } from "../../operations/flowCancelled"
import { runOperation } from "../../operations/operations"
import copy from "../../payDetails/payDetails.copy"
import type { ShortLinkSession } from "../requests/shortLinks"
import { announceLink } from "../requests/shortRequest"

/** What publishing reads of the session: its signer, its operations and the account's secret. */
export type PayDetailsSession = ShortLinkSession & {
  auth: SecretAuth
  payDetails: PayDetailsStore | null
}

type SecretAuth = Pick<RegistrationSeedStores["auth"], "getSecretKey">

/** The key the account's record is signed and found by; only its master secret derives it. */
async function accountKey(auth: SecretAuth): Promise<LinkKey> {
  const secret = await auth.getSecretKey()
  if (!secret) throw new WalletError("wallet.notReady", "no master secret")
  return payDetailsLinkKey(secret)
}

/**
 * What a request or a split showing `ways` carries: the record's seed and those of its methods still
 * saved, every one when `ways` is unset. Undefined when that leaves none.
 */
export async function payDetailsRef(
  session: Pick<PayDetailsSession, "auth" | "payDetails">,
  ways?: readonly number[],
): Promise<PayDetailsRef | undefined> {
  const store = session.payDetails
  if (!store) return undefined
  await store.ready
  const saved = store.view.get().records[0]?.methods ?? []
  const methods = saved.map((m) => m.id).filter((id) => !ways || ways.includes(id))
  if (methods.length === 0) return undefined
  return { seed: bytesToHex((await accountKey(session.auth)).seed), methods }
}

/**
 * Publishes `details` as the account's next version: one past the newest this device or the chain
 * holds, so readers never keep an older one. Resolves once the Store holds them; the send goes on as
 * the record's Operation, and the bell reports how it ends.
 */
export async function savePayDetails(
  session: PayDetailsSession,
  details: PayDetails,
): Promise<void> {
  const store = session.payDetails
  if (!store) throw new WalletError("wallet.notReady", "a visitor has no pay details")
  const key = await accountKey(session.auth)
  const bytes = encodePayDetails(details)
  const deps = { session, ...(await signerKitOf(session)) }
  const found = await readPayDetails(deps.wallet.node, deps.contractService, key.seed)
  await store.ready
  const held = store.view.get().records[0]
  const version = Math.max(found?.version ?? 0, held?.version ?? 0) + 1
  const operationId = `pay-details_${version}_${crypto.randomUUID()}`
  await store.apply({ type: "saved", version, operationId, ...details })
  const { operations, page } = session
  void bestEffort(
    "unknown",
    runOperation(
      session,
      flowCancelled(page.platform),
      { operationId, flow: "pay-details", summary: copy.summary },
      async (op) => {
        // No screen waits on it, so the bell reports how it ends.
        await operations.apply(operationId, { type: "handedOff", at: page.now() })
        await announceLink(
          deps,
          LinkKind.PayDetails,
          key,
          linkRecordPayloads({ version, bytes }),
          op,
        )
      },
    ),
  )
}

/** A failed read of the chain tries again after a minute, backing off to an hour. */
const REBUILD_BACKOFF = { baseMs: 60_000, maxMs: 3_600_000 }

/**
 * Reads the account's pay-details record into its Store once per session: the details a new device
 * has never seen, or an edit made on another one.
 */
export function payDetailsRebuild(deps: {
  wallet: Service<{ node: Pick<AztecNode, "getPrivateLogsByTags"> }>
  contractService: Service<LinkLocatorClasses>
  payDetails: Pick<PayDetailsStore, "apply">
  auth: SecretAuth
}): Task {
  return task("payDetailsRebuild", {
    needs: { wallet: deps.wallet, contractService: deps.contractService },
    after: { historyAtHead: true },
    every: "once",
    backoff: REBUILD_BACKOFF,
    run: async ({ wallet, contractService }) => {
      const { seed } = await accountKey(deps.auth)
      const found = await readPayDetails(wallet.node, contractService, seed)
      if (found) await deps.payDetails.apply({ type: "found", ...found })
    },
  })
}

/**
 * A requester's pay-details record by the seed a link carries (0x-hex), read through `node`. A
 * browser with no account has no contract service; the bundled locator still finds it.
 */
export function payDetailsReads(
  query: QueryFactory,
  node: () => Pick<AztecNode, "getPrivateLogsByTags">,
) {
  return query<[string], FoundPayDetails | null>("payDetails", {
    load: (seed) => readPayDetails(node(), bundledLinkLocator, hexToBytes(seed as Hex)),
  })
}

export type PayDetailsReads = ReturnType<typeof payDetailsReads>
