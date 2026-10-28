// @vitest-environment node
/** A pot everyone can see before it exists: the creator has a draft, every other member has only
 *  the invite that arrived in chat. The created pot has to REPLACE that row, not join it. */
import { describe, expect, it } from "vitest"
import type { PaymentRequest } from "@obsidion/front-core"
import {
  pendingPotRows,
  pendingPotSubtitle,
  pendingPotTitle,
  sharedPotLinks,
} from "../../../../src/features/paylink/pendingPots"
import { potInviteRequestId, potLinkRequestId } from "../../../../src/features/paylink/potDraft"

const DRAFT = "1700000000-ab12cd"

const invite = (over: Partial<PaymentRequest> = {}): PaymentRequest =>
  ({
    id: potInviteRequestId(DRAFT, "me"),
    contactTag: "alice",
    amount: 0,
    asset: "zkUSD",
    direction: "incoming",
    status: "pending",
    createdAt: 1000,
    kind: "contact",
    invite: "split-pot",
    potMode: "multisig",
    ...over,
  } as PaymentRequest)

const delivered = (over: Partial<PaymentRequest> = {}): PaymentRequest =>
  ({
    id: potLinkRequestId(DRAFT),
    contactTag: "alice",
    amount: 0,
    asset: "zkUSD",
    direction: "incoming",
    status: "pending",
    createdAt: 2000,
    kind: "contact",
    link: "https://w/link#frag123",
    ...over,
  } as PaymentRequest)

describe("pendingPotRows", () => {
  it("turns an open invite into a pending row addressed by its request id", () => {
    const [row] = pendingPotRows([invite({ potName: "Ski trip", potKind: "group" })])
    expect(row).toMatchObject({
      draftId: DRAFT,
      requestId: potInviteRequestId(DRAFT, "me"),
      kind: "group",
      name: "Ski trip",
      creatorTag: "alice",
      state: "invited",
    })
  })

  it("reads an accepted invite as joined and still waiting on the creator", () => {
    const [row] = pendingPotRows([invite({ status: "accepted" })])
    expect(row!.state).toBe("joined")
    expect(pendingPotSubtitle(row!)).toBe("Joined. Starts when @alice creates it")
  })

  it("drops a declined or cancelled invite", () => {
    expect(pendingPotRows([invite({ status: "declined" })])).toEqual([])
    expect(pendingPotRows([invite({ status: "cancelled" })])).toEqual([])
  })

  it("replaces the pending row with the pot once its link arrives", () => {
    const rows = [invite({ status: "accepted" }), delivered()]
    expect(pendingPotRows(rows)).toEqual([])
    expect(sharedPotLinks(rows)).toEqual([
      {
        draftId: DRAFT,
        fragment: "frag123",
        url: "https://w/link#frag123",
        kind: "pot",
        name: undefined,
        createdAt: 2000,
      },
    ])
  })

  it("keeps one row per draft when a creator re-invites", () => {
    const rows = pendingPotRows([
      invite({ createdAt: 1000 }),
      invite({ createdAt: 3000, status: "accepted" }),
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]!.state).toBe("joined")
  })

  it("ignores the creator's own outgoing invite rows", () => {
    expect(pendingPotRows([invite({ direction: "outgoing" })])).toEqual([])
  })

  it("ignores an ordinary payment request", () => {
    expect(pendingPotRows([invite({ id: "req-1", invite: undefined })])).toEqual([])
  })

  it("names an unnamed pot by what it is", () => {
    expect(pendingPotTitle({ kind: "pot" })).toBe("Pot")
    expect(pendingPotTitle({ kind: "group" })).toBe("Group")
    expect(pendingPotTitle({ kind: "group", name: "Flat bills" })).toBe("Flat bills")
  })
})

describe("sharedPotLinks", () => {
  it("ignores a link message that is not a created pot", () => {
    expect(sharedPotLinks([delivered({ id: "pot-other" })])).toEqual([])
    expect(sharedPotLinks([delivered({ link: "https://w/link" })])).toEqual([])
  })
})
