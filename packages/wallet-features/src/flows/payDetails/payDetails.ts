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
import { announceLink, beginPublish, BY_TASK } from "../requests/shortRequest"
import type { PayWaySave } from "./payWays"

export type PayDetailsSession = ShortLinkSession &
  Pick<Session, "db"> & {
    auth: SecretAuth
    payDetails: PayDetailsStore | null
  }

type SecretAuth = Pick<RegistrationSeedStores["auth"], "getSecretKey">

type SignerKit = Awaited<ReturnType<typeof signerKitOf>>

async function accountKey(auth: SecretAuth): Promise<LinkKey> {
  const secret = await auth.getSecretKey()
  if (!secret) throw new WalletError("wallet.notReady", "no master secret")
  return payDetailsLinkKey(secret)
}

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

export async function setPayWayShown(
  session: Pick<PayDetailsSession, "payDetails">,
  id: number,
  on: boolean,
): Promise<void> {
  await storeOf(session).apply({ type: "shown", id, on })
}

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

async function nextVersion(session: PayDetailsSession, kit: SignerKit, key: LinkKey) {
  const store = storeOf(session)
  const found = await readPayDetails(kit.wallet.node, kit.contractService, key.seed)
  await store.ready
  const held = store.view.get().records[0]
  const ahead = found && found.version > (held?.version ?? 0) ? found : undefined
  const version = Math.max(found?.version ?? 0, held?.version ?? 0) + 1
  return { held, ahead, version, operationId: `pay-details_${version}_${crypto.randomUUID()}` }
}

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
  encodePayDetails(details)
  await save(session, version, details, operationId)
  void bestEffort("unknown", publish(session, kit, key, version, details, operationId))
  return result
}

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

const BACKOFF = { baseMs: 60_000, maxMs: 3_600_000 }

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

export function payDetailsReads(
  query: QueryFactory,
  node: () => Pick<AztecNode, "getPrivateLogsByTags">,
) {
  return query<[string], FoundPayDetails | null>("payDetails", {
    load: (seed) => readPayDetails(node(), bundledLinkLocator, hexToBytes(seed as Hex)),
  })
}

export type PayDetailsReads = ReturnType<typeof payDetailsReads>
