/** The creator's flow: a draft saved as a donation link under a fresh key, then announced. */
import { TxInFlightError, WalletError } from "@obsidion/core/errors"
import {
  loadRecords,
  memoryStore,
  operationIndex,
  signerKitOf,
  withOperation,
  type DonationLinkRecord,
  type Database,
  type DonationLinks,
  type OperationRecord,
  type Operations,
  type Page,
  type ReadonlyStore,
  type Session,
  type SponsorParts,
} from "@obsidion/front-core/headless"
import { encodeDonationLocatorPayload, LinkKind, randomLinkKey } from "@obsidion/sdk"
import { bytesToHex, hexToBytes } from "viem"
import { fmt } from "../../fmt"
import { flowCancelled } from "../../operations/flowCancelled"
import { runOperation } from "../../operations/operations"
import copy from "../../donate/donationLink.copy"
import { announceCode } from "../requests/shortRequest"
import { shortDonationUrl } from "../shortLinks"
import { selectDonationDraft, type DonationDraft } from "./donationDraft"

export interface NewDonationState {
  /** The draft's problems show: Create was pressed. */
  shown: boolean
  /** A new link is being saved. */
  saving: boolean
  /** The links whose announce this flow runs, by seed. */
  publishing: readonly string[]
}

export type NewDonationEvent =
  | { type: "shown" }
  | { type: "saving" }
  /** `ok`: the link is saved, and the form takes the next draft. */
  | { type: "saved"; ok: boolean }
  | { type: "publishing"; seed: string }
  /** The announce's run ended, however it went: its operation says how. */
  | { type: "published"; seed: string }

export function newDonationTransition(s: NewDonationState, e: NewDonationEvent): NewDonationState {
  switch (e.type) {
    case "shown":
      return s.shown ? s : { ...s, shown: true }
    case "saving":
      return { ...s, saving: true }
    case "saved":
      return { ...s, saving: false, shown: e.ok ? false : s.shown }
    case "publishing":
      return s.publishing.includes(e.seed) ? s : { ...s, publishing: [...s.publishing, e.seed] }
    case "published":
      return { ...s, publishing: s.publishing.filter((seed) => seed !== e.seed) }
  }
}

export type DonationLinkStatus = "publishing" | "published" | "unpublished"

export interface DonationLinkRow {
  seed: string
  title: string
  url: string
  status: DonationLinkStatus
}

const STATUS = {
  settled: "published",
  local: "publishing",
  sent: "publishing",
  failed: "unpublished",
  unsent: "unpublished",
} as const

/**
 * Each saved link with its share URL and how its announce stands: its operation's state, or with
 * the operation gone, the hash the link saved.
 */
export function selectDonationLinks(
  links: readonly DonationLinkRecord[],
  operations: readonly OperationRecord[],
  publishing: readonly string[],
  cardOrigin: string,
): DonationLinkRow[] {
  const index = operationIndex(operations)
  return links.map((link) => {
    const status = STATUS[withOperation(link, index).funding]
    return {
      seed: link.seed,
      title: link.title,
      url: shortDonationUrl(cardOrigin, hexToBytes(link.seed)),
      status: status === "unpublished" && publishing.includes(link.seed) ? "publishing" : status,
    }
  })
}

/** What saving an announce's hash writes to: the link's store and its operation's, on one database. */
export interface DonationHashStores {
  db: Pick<Database, "write">
  operations: Pick<Operations, "ready" | "apply" | "view">
  links: Pick<DonationLinks, "ready" | "apply">
}

/**
 * The announce's `onTxHash`: its operation and its link take the hash in one write, before the node
 * takes the tx, so a reload finds both.
 */
export function saveDonationTxHash(stores: DonationHashStores, link: DonationLinkRecord) {
  return async (txHash: string): Promise<void> => {
    const { db, operations, links } = stores
    await Promise.all([operations.ready, links.ready])
    await db.write(async (w) => {
      const sent = await operations.apply(link.operationId, { type: "sent", txHash }, w)
      const held = await links.apply(link.seed, { type: "sent", txHash }, w)
      if (!sent || held?.txHash !== txHash)
        throw new WalletError("invariant", "donation link: no record for its hash")
    })
  }
}

/**
 * Before a link is announced again: clears the hash its operation failed with, so the next
 * announce saves its own.
 */
export async function dropFailedTxHash(
  stores: DonationHashStores,
  link: DonationLinkRecord,
): Promise<void> {
  const { db, operations, links } = stores
  await Promise.all([operations.ready, links.ready])
  const op = (await loadRecords(operations.view)).find((r) => r.operationId === link.operationId)
  const txHash = op?.state === "failed" ? op.txHash : undefined
  if (!txHash) return
  await db.write((w) => links.apply(link.seed, { type: "dropped", txHash }, w))
}

export interface NewDonationDeps {
  links: Pick<DonationLinks, "view" | "add">
  /** Announces a saved link under its key, as its operation. */
  publish(link: DonationLinkRecord): Promise<void>
  /** Readies a link whose announce failed to be announced again. */
  drop(link: DonationLinkRecord): Promise<void>
  now(): number
  errors: { report(e: unknown, context: string): void }
}

/** The session a link is published in: an account's, with its sponsor and the page's prover. */
export type NewDonationSession = Session &
  SponsorParts & { page: Pick<Page, "platform" | "prover"> }

/** What the creator's flow reads and runs in an account's session. */
export function newDonationDeps(session: NewDonationSession): NewDonationDeps {
  const links = session.donationLinks
  if (!links) throw new WalletError("invariant", "a visitor makes no donation link")
  const { platform } = session.page
  const stores = { db: session.db, operations: session.operations, links }
  return {
    links,
    drop: (link) => dropFailedTxHash(stores, link),
    now: session.page.now,
    errors: platform.errors,
    publish: (link) =>
      runOperation(
        session,
        flowCancelled(platform),
        {
          operationId: link.operationId,
          flow: "donation-link",
          summary: fmt(copy.summary, { title: link.title }),
        },
        async (op) => {
          const kit = await signerKitOf(session)
          const key = { secretKey: hexToBytes(link.secretKey), seed: hexToBytes(link.seed) }
          const { recipient, title, terms } = link
          const bytes = encodeDonationLocatorPayload({
            recipient,
            title,
            ...(terms ? { terms } : {}),
          })
          const sent = saveDonationTxHash(stores, link)
          await announceCode({ session, ...kit }, key, bytes, { ...op, sent }, LinkKind.Donation)
        },
      ),
  }
}

/**
 * The creator's flow. Create saves the link, key and all, before its one sponsored announce goes
 * out with no passkey, so a reload never loses it; its operation then says how publishing goes.
 */
export function openNewDonationFlow(deps: NewDonationDeps) {
  const state = memoryStore<NewDonationState>({ shown: false, saving: false, publishing: [] })
  let ended: AbortSignal | undefined
  const dispatch = (event: NewDonationEvent) => {
    if (!ended?.aborted) state.set(newDonationTransition(state.get(), event))
  }
  const report = (e: unknown) => {
    if (!ended?.aborted) deps.errors.report(e, "donation-link:create")
  }
  const publish = (link: DonationLinkRecord, again: boolean) => {
    if (state.get().publishing.includes(link.seed)) return
    dispatch({ type: "publishing", seed: link.seed })
    void (async () => {
      if (again) await deps.drop(link)
      await deps.publish(link)
    })()
      .catch((e: unknown) => {
        // In flight: the chain settles the operation, which the screen reads.
        if (!(e instanceof TxInFlightError)) report(e)
      })
      .finally(() => dispatch({ type: "published", seed: link.seed }))
  }
  return {
    state: state.readonly as ReadonlyStore<NewDonationState>,
    /** The account's links, newest first. */
    links: deps.links.view,
    start(signal: AbortSignal) {
      ended = signal
    },
    /** Resolves true once the draft is saved as a link and its announce has started. */
    async create(draft: DonationDraft): Promise<boolean> {
      dispatch({ type: "shown" })
      const { link } = selectDonationDraft(draft)
      if (!link || state.get().saving) return false
      const key = randomLinkKey()
      const record: DonationLinkRecord = {
        seed: bytesToHex(key.seed),
        secretKey: bytesToHex(key.secretKey),
        ...link,
        operationId: `donation-link_${crypto.randomUUID()}`,
        createdAt: deps.now(),
      }
      dispatch({ type: "saving" })
      try {
        await deps.links.add(record)
      } catch (e) {
        report(e)
        dispatch({ type: "saved", ok: false })
        return false
      }
      dispatch({ type: "saved", ok: true })
      publish(record, false)
      return true
    },
    /** Announces a saved link again, under the same key and operation. */
    publish(seed: string) {
      const link = deps.links.view.get().records.find((r) => r.seed === seed)
      if (link) publish(link, true)
    },
  }
}

export type NewDonationFlow = ReturnType<typeof openNewDonationFlow>
