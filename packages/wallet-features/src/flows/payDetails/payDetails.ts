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
  type Session,
  type Task,
} from "@obsidion/front-core/headless"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import {
  bundledLinkLocator,
  linkRecordPayloads,
  LinkKind,
  type LinkKey,
  type ContractClasses,
} from "@obsidion/sdk"
import { flowCancelled } from "../../operations/flowCancelled"
import { runBegunOperation, type BegunOptions } from "../../operations/operations"
import copy from "../../payDetails/payDetails.copy"
import type { ShortLinkSession } from "../requests/shortLinks"
import { beginPublish, BY_TASK } from "../operations/sponsoredSend"
import { announceLink } from "../requests/shortRequest"
import type { PayWaySave } from "./payWays"

/** What publishing reads of the session: its signer, its operations and the account's secret. */
export type PayDetailsSession = ShortLinkSession &
  Pick<Session, "db"> & {
    auth: SecretAuth
    payDetails: PayDetailsStore | null
  }

type SecretAuth = Pick<RegistrationSeedStores["auth"], "getSecretKey">

type SignerKit = Awaited<ReturnType<typeof signerKitOf>>

/** The key the account's record is signed and found by; only its master secret derives it. */
async function accountKey(auth: SecretAuth): Promise<LinkKey> {
  const secret = await auth.getSecretKey()
  if (!secret) throw new WalletError("wallet.notReady", "no master secret")
  return payDetailsLinkKey(secret)
}

/**
 * What a request or a split showing `ways` carries: the record's seed and those of its methods still
 * saved. Unset, `ways` is every one this device doesn't hide. Undefined when that leaves none.
 */
export async function payDetailsRef(
  session: Pick<PayDetailsSession, "auth" | "payDetails">,
  ways?: readonly number[],
): Promise<PayDetailsRef | undefined> {
  const store = session.payDetails
  if (!store) return undefined
  await store.ready
  const record = store.view.get().records[0]
  const hidden = record?.hidden ?? []
  const methods = (record?.methods ?? [])
    .map((m) => m.id)
    .filter((id) => (ways ? ways.includes(id) : !hidden.includes(id)))
  if (methods.length === 0) return undefined
  return { seed: bytesToHex((await accountKey(session.auth)).seed), methods }
}

const storeOf = (session: Pick<PayDetailsSession, "payDetails">): PayDetailsStore => {
  if (!session.payDetails) throw new WalletError("wallet.notReady", "a visitor has no pay details")
  return session.payDetails
}

/** Shows or hides a saved way on the receive link, on this device only. */
export async function setPayWayShown(
  session: Pick<PayDetailsSession, "payDetails">,
  id: number,
  on: boolean,
): Promise<void> {
  await storeOf(session).apply({ type: "shown", id, on })
}

/**
 * Saves `details` as version `version` of the account's details, beginning their publish in the
 * same write, `background` when a Task saves them.
 */
const save = (
  session: PayDetailsSession,
  version: number,
  details: PayDetails,
  operationId: string,
  options?: BegunOptions,
) =>
  beginPublish(
    session,
    { operationId, flow: "pay-details", summary: copy.summary },
    (w) => storeOf(session).apply({ type: "saved", version, operationId, ...details }, w),
    options,
  )

/**
 * Publishes version `version` of the account's details as the Operation its save began. Resolves
 * once it is sent, and throws when it fails: `payDetailsPublish` publishes a failed one again.
 */
function publish(
  session: PayDetailsSession,
  kit: SignerKit,
  key: LinkKey,
  version: number,
  details: PayDetails,
  operationId: string,
  options?: BegunOptions,
): Promise<void> {
  const payloads = linkRecordPayloads({ version, bytes: encodePayDetails(details) })
  return runBegunOperation(
    session,
    flowCancelled(session.page.platform),
    operationId,
    (op) => announceLink({ session, ...kit }, LinkKind.PayDetails, key, payloads, op),
    options,
  )
}

/**
 * The newest details this device holds, the chain's newer version when another device published
 * one, and the next version: one past both, so readers never keep an older one. It reads the chain
 * and writes nothing.
 */
async function nextVersion(session: PayDetailsSession, kit: SignerKit, key: LinkKey) {
  const store = storeOf(session)
  const found = await readPayDetails(kit.wallet.node, kit.contractService, key.seed)
  await store.ready
  const held = store.view.get().records[0]
  const ahead = found && found.version > (held?.version ?? 0) ? found : undefined
  const version = Math.max(found?.version ?? 0, held?.version ?? 0) + 1
  return { held, ahead, version, operationId: `pay-details_${version}_${crypto.randomUUID()}` }
}

/**
 * Saves `change` applied to the account's newest details as their next version. The newest are the
 * chain's when another device published past this one, so an edit made there stays. Resolves once
 * the Store holds them, or with why the change no longer fits them; the send goes on as the
 * record's Operation, and the bell reports how it ends.
 */
export async function savePayDetails(
  session: PayDetailsSession,
  change: (details: PayDetails | undefined) => PayWaySave,
): Promise<PayWaySave> {
  const key = await accountKey(session.auth)
  const kit = await signerKitOf(session)
  const { held, ahead, version, operationId } = await nextVersion(session, kit, key)
  const result = change(ahead ?? held)
  if (!("details" in result)) return result
  const { details } = result
  // Refuse details the record could not hold before anything is saved.
  encodePayDetails(details)
  await save(session, version, details, operationId)
  void bestEffort("unknown", publish(session, kit, key, version, details, operationId))
  return result
}

/**
 * Publishes the account's details again as their next version, as `payDetailsPublish`'s background
 * Operation, and resolves once it is sent. When the chain holds a newer version, another device
 * published it: this device takes it instead and publishes nothing.
 */
async function republish(session: PayDetailsSession, kit: SignerKit): Promise<void> {
  const key = await accountKey(session.auth)
  const { held, ahead, version, operationId } = await nextVersion(session, kit, key)
  if (ahead) {
    await storeOf(session).apply({ type: "found", ...ahead })
    return
  }
  if (!held) return
  const details = { lastId: held.lastId, methods: held.methods }
  await save(session, version, details, operationId, BY_TASK)
  await publish(session, kit, key, version, details, operationId, BY_TASK)
}

/** A failed read or publish tries again after a minute, backing off to an hour. */
const BACKOFF = { baseMs: 60_000, maxMs: 3_600_000 }

/**
 * Reads the account's pay-details record into its Store once per session: the details a new device
 * has never seen, or an edit made on another one.
 */
export function payDetailsRebuild(deps: {
  wallet: Service<{ node: Pick<AztecNode, "getPrivateLogsByTags"> }>
  contractService: Service<ContractClasses>
  payDetails: Pick<PayDetailsStore, "apply">
  auth: SecretAuth
}): Task {
  return task("payDetailsRebuild", {
    needs: { wallet: deps.wallet, contractService: deps.contractService },
    after: { historyAtHead: true },
    every: "once",
    backoff: BACKOFF,
    run: async ({ wallet, contractService }) => {
      const { seed } = await accountKey(deps.auth)
      const found = await readPayDetails(wallet.node, contractService, seed)
      if (found) await deps.payDetails.apply({ type: "found", ...found })
    },
  })
}

/**
 * Publishes the account's details again when their last publish failed, a tab closed mid-publish
 * included. A publish that fails in it backs the Task off.
 */
export function payDetailsPublish(session: PayDetailsSession): Task[] {
  const store = session.payDetails
  if (!store || !session.account) return []
  const needs = {
    wallet: session.wallet,
    contractService: session.contractService,
    account: session.account,
  }
  return [
    task("payDetailsPublish", {
      needs,
      on: { held: store.view, operations: session.operations.view },
      every: "once",
      backoff: BACKOFF,
      run: async ({ wallet, contractService, account, held, operations }) => {
        const operationId = held.records[0]?.operationId
        const failed = operations.records.some(
          (r) => r.operationId === operationId && r.state === "failed",
        )
        if (failed) await republish(session, { wallet, contractService, account })
      },
    }),
  ]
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
