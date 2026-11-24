/** The creator's flow: a draft published as a short donation link under a fresh key. */
import { TxInFlightError } from "@obsidion/core/errors"
import {
  memoryStore,
  signerKitOf,
  type Page,
  type ReadonlyStore,
  type Session,
  type SponsorParts,
} from "@obsidion/front-core/headless"
import { encodeDonationLocatorPayload, LinkKind, randomLinkKey } from "@obsidion/sdk"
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
  /** The link being published, by its operation, and the URL it is shared by. */
  published?: { operationId: string; url: string }
}

export type NewDonationEvent =
  | { type: "shown" }
  /** `replaces`: the link held before failed on chain, so this one takes its place. */
  | { type: "published"; operationId: string; url: string; replaces: boolean }
  /** Publishing `operationId` failed before it was sent. */
  | { type: "failed"; operationId: string }
  /** The creator starts another. */
  | { type: "another" }

export function newDonationTransition(s: NewDonationState, e: NewDonationEvent): NewDonationState {
  switch (e.type) {
    case "shown":
      return s.shown ? s : { ...s, shown: true }
    case "published":
      if (s.published && !e.replaces) return s
      return { ...s, published: { operationId: e.operationId, url: e.url } }
    case "failed":
      return s.published?.operationId === e.operationId ? { shown: false } : s
    case "another":
      return { shown: false }
  }
}

/** The session a link is published in: an account's, with its sponsor and the page's prover. */
export type NewDonationSession = Session &
  SponsorParts & { page: Pick<Page, "platform" | "prover"> }

export interface NewDonationDeps {
  session: NewDonationSession
  /** The host whose `/d/` serves a donation link's card. */
  cardOrigin: string
}

/**
 * The creator's flow. Create publishes the draft with one sponsored announce and no passkey; its
 * operation then says how it goes, and the screen reads that.
 */
export function openNewDonationFlow({ session, cardOrigin }: NewDonationDeps) {
  const state = memoryStore<NewDonationState>({ shown: false })
  let ended: AbortSignal | undefined
  const dispatch = (event: NewDonationEvent) => {
    if (!ended?.aborted) state.set(newDonationTransition(state.get(), event))
  }
  const { platform } = session.page
  return {
    state: state.readonly as ReadonlyStore<NewDonationState>,
    start(signal: AbortSignal) {
      ended = signal
    },
    create(draft: DonationDraft) {
      dispatch({ type: "shown" })
      const { link } = selectDonationDraft(draft)
      if (!link) return
      const held = state.get().published
      const replaces = session.operations.view
        .get()
        .records.some((r) => r.operationId === held?.operationId && r.state === "failed")
      const key = randomLinkKey()
      const operationId = `donation-link_${crypto.randomUUID()}`
      const url = shortDonationUrl(cardOrigin, key.seed)
      const before = state.get()
      dispatch({ type: "published", operationId, url, replaces })
      if (state.get() === before) return
      const bytes = encodeDonationLocatorPayload(link)
      void runOperation(
        session,
        flowCancelled(platform),
        { operationId, flow: "donation-link", summary: fmt(copy.summary, { title: link.title }) },
        async (op) => {
          const kit = await signerKitOf(session)
          await announceCode({ session, ...kit }, key, bytes, op, LinkKind.Donation)
        },
      ).catch((e: unknown) => {
        // In flight: the chain settles the operation, which the screen reads.
        if (e instanceof TxInFlightError) return
        if (!ended?.aborted) platform.errors.report(e, "donation-link:create")
        dispatch({ type: "failed", operationId })
      })
    },
    another() {
      dispatch({ type: "another" })
    },
  }
}

export type NewDonationFlow = ReturnType<typeof openNewDonationFlow>
