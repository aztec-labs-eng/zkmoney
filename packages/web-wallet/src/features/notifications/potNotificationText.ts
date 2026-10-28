/** The words of each pot and group bell entry. Kept apart from the bell's sources and watchers. */
import { potProposalFromWire, type PotProposalWire } from "@obsidion/sdk"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import {
  money,
  normalizeTag,
  potKindOf,
  potTitle,
  sanitizeGroupMessage,
  sanitizePotName,
  type GroupAbout,
  type PaymentRequest,
  type PotAbout,
  type PotActivityData,
  type PotNotificationContext,
} from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { fmt } from "../../lib/fmt"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { describePotProposal, type PotProposalForm } from "../paylink/potProposals"
import { decodeSplitFragment } from "../paylink/splitFragment"
import copy from "./potNotifications.copy"

const decimals = () => tokenDecimalsForNetwork(getConfig().network)

/** A pot proposal in words, naming members by tag and the viewer as "you". */
export function potProposalWords(
  fragment: string,
  wire: PotProposalWire,
  form: PotProposalForm,
  value: (atomic: bigint) => bigint,
): string | undefined {
  try {
    const params = decodeSplitFragment(fragment)
    const members = (params.members ?? []).map((m) => m.toString().toLowerCase())
    const me = loadWalletIdentity()?.address?.toLowerCase()
    const who = (address: string) => {
      const at = members.indexOf(address.toLowerCase())
      const tag = at >= 0 ? normalizeTag(params.memberTags?.[at] ?? "") : undefined
      return address.toLowerCase() === me ? "you" : tag ? `@${tag}` : "someone"
    }
    return describePotProposal(
      potProposalFromWire(wire),
      who,
      (v) => money(value(v), decimals()),
      members,
      form,
    )
  } catch {
    return undefined
  }
}

export interface PotNotificationText {
  title: string
  description: string
}

const kindWord = (request: PaymentRequest) =>
  potKindOf(request) === "group" ? copy.kind.group : copy.kind.pot

/** The pot's name when it has one, else the wording that reads best without one. */
const nameOr = (name: string | undefined, fallback: string) => sanitizePotName(name) ?? fallback

const PREVIEW_CHARS = 80

function preview(text: string): string {
  const chars = [...text]
  return chars.length <= PREVIEW_CHARS ? text : `${chars.slice(0, PREVIEW_CHARS - 1).join("")}…`
}

function groupText(name: string, event: GroupAbout): PotNotificationText {
  const g = copy.group
  const $ = (amount: bigint) => money(amount, decimals())
  switch (event.kind) {
    case "cost":
      return {
        title: g.cost,
        description: fmt(g.costDescription, { by: event.by, amount: $(event.amount), name }),
      }
    case "costRemoved":
      return {
        title: g.costRemoved,
        description: fmt(g.costRemovedDescription, { by: event.by, amount: $(event.amount), name }),
      }
    case "round": {
      const owe = event.edges.filter((e) => e.direction === "owe")
      const owed = event.edges.filter((e) => e.direction === "owed")
      const total = (rows: typeof owe) => rows.reduce((sum, e) => sum + e.amount, 0n)
      const description =
        owe.length === 1
          ? fmt(g.oweOne, { tag: owe[0]!.counterpartyTag, amount: $(owe[0]!.amount), name })
          : owe.length > 1
          ? fmt(g.oweMany, { amount: $(total(owe)), count: owe.length, name })
          : owed.length === 1
          ? fmt(g.owedOne, { tag: owed[0]!.counterpartyTag, amount: $(owed[0]!.amount), name })
          : fmt(g.owedMany, { count: owed.length, amount: $(total(owed)), name })
      return { title: g.settleUp, description }
    }
    case "payment":
      return {
        title: g.payment,
        description: fmt(g.paymentDescription, { from: event.from, amount: $(event.amount), name }),
      }
    case "message":
      return {
        title: name,
        description: fmt(g.message, {
          by: event.by,
          text: preview(sanitizeGroupMessage(event.text)),
        }),
      }
    case "nudge":
      return {
        title: g.nudge,
        description: fmt(g.nudgeDescription, {
          from: event.from,
          what: event.amount !== undefined ? $(event.amount) : g.nudgeUp,
          name,
        }),
      }
    case "potStarted":
      return {
        title: g.potStarted,
        description: fmt(g.potStartedDescription, {
          by: event.by,
          pot: nameOr(event.potName, g.aPot),
          name,
        }),
      }
  }
}

const PROPOSAL_COPY = copy.proposal

/** A proposal in words for the bell; a pot that saves is named without its figures. */
function proposalWhat(pot: PotNotificationContext, wire: PotProposalWire): string | undefined {
  const portal = decodeSplitFragmentSafe(pot.fragment)?.potArrivalPortal
  if (portal && !portal.isZero()) return undefined
  return potProposalWords(pot.fragment, wire, "gerund", (v) => v)
}

function decodeSplitFragmentSafe(fragment: string) {
  try {
    return decodeSplitFragment(fragment)
  } catch {
    return undefined
  }
}

/** The words of a pot or group entry. */
export function potNotificationText(about: PotAbout): PotNotificationText {
  switch (about.kind) {
    case "potInvite": {
      const { request } = about
      const group = potKindOf(request) === "group"
      const name = nameOr(request.potName, fmt(copy.invite.a, { kind: kindWord(request) }))
      return {
        title: group ? copy.invite.groupTitle : copy.invite.potTitle,
        description: fmt(copy.invite.description, { tag: request.contactTag, name }),
      }
    }
    case "potCreated": {
      const { request } = about
      return {
        title: copy.created.title,
        description: fmt(copy.created.description, {
          tag: request.contactTag,
          name: nameOr(request.potName, copy.created.thePot),
        }),
      }
    }
    case "potMember": {
      const { request, joined } = about
      const name = nameOr(request.potName, fmt(copy.answer.your, { kind: kindWord(request) }))
      return joined
        ? {
            title: copy.answer.joined,
            description: fmt(copy.answer.joinedDescription, { tag: request.contactTag, name }),
          }
        : {
            title: copy.answer.declined,
            description: fmt(copy.answer.declinedDescription, { tag: request.contactTag, name }),
          }
    }
    case "potProposal": {
      const { pot, proposal, stage, by } = about
      const name = nameOr(pot.name, copy.yourPot)
      const words = PROPOSAL_COPY[proposal.action] ?? PROPOSAL_COPY.close
      const what = proposalWhat(pot, proposal)
      if (stage === "ready")
        return {
          title: copy.ready.title,
          description: what
            ? fmt(copy.ready.what, { what: `${what[0]!.toUpperCase()}${what.slice(1)}`, name })
            : fmt(copy.ready.any, { name }),
        }
      if (stage === "approved")
        return {
          title: copy.approved.title,
          description: fmt(copy.approved.description, {
            who: by ? `@${by}` : copy.approved.aMember,
            what: what ?? `${words.what} ${name}`,
          }),
        }
      return {
        title: words.title,
        description: by
          ? fmt(copy.proposed, { by, what: words.what, name })
          : fmt(copy.proposedAnon, { name }),
      }
    }
    case "group":
      return groupText(nameOr(about.group.name, copy.group.yourGroup), about.event)
  }
}

/** The words of what a pot did on chain. */
export function potActivityText(data: PotActivityData): PotNotificationText {
  const a = copy.activity
  const name = nameOr(data.name, copy.yourPot)
  const $ = (amount: bigint) => money(amount, decimals())
  const { activity } = data
  switch (activity.kind) {
    case "paidYou":
      return {
        title: a.paidYou,
        description: fmt(activity.refunded ? a.refundedYouDescription : a.paidYouDescription, {
          pot: potTitle(data.name),
          amount: $(activity.amount),
        }),
      }
    case "fund":
      return {
        title: a.fund,
        description: fmt(a.fundDescription, {
          who: activity.who,
          amount: $(activity.amount),
          name,
        }),
      }
    case "paid":
      return {
        title: a.paid,
        description: fmt(a.paidDescription, {
          name,
          what: activity.detail ?? fmt(a.paidAmount, { amount: $(activity.amount) }),
        }),
      }
    case "paidUnknown":
      return { title: a.paid, description: fmt(a.paidUnknown, { name }) }
    case "settled": {
      const done =
        activity.amount > 0n
          ? fmt(activity.refunded ? a.refundedAmount : a.paidOutAmount, {
              name,
              amount: $(activity.amount),
            })
          : fmt(activity.refunded ? a.refundedEveryone : a.paidOut, { name })
      return {
        title: activity.refunded ? a.refundedTitle : a.paidOutTitle,
        description: activity.waiting ? fmt(a.waiting, { done }) : done,
      }
    }
    case "expired":
      return {
        title: a.expired,
        description:
          activity.mine > 0n
            ? fmt(a.expiredMine, { amount: $(activity.mine), name })
            : fmt(a.expiredAny, { name }),
      }
  }
}

/** A pot deposit's bridge words. */
export const potDepositCopy = copy.deposit
