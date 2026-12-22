import { isBaseUnits, type GoldenTicketQuote } from "@obsidion/core/constants"
import type { RegistrationSchedule } from "@obsidion/core/types"
import { AccountServiceClient } from "../../oxide/accountServiceClient"
import {
  goldenTicketBurn,
  goldenTicketCoverage,
  type GoldenTicketCoverage,
} from "../../oxide/goldenTicketFunding"
import { WalletError } from "../errors"
import type { QueryEntry, QueryFactory } from "../runtime/query"

export interface GoldenTicketOffer {
  threshold: string
  schedule: { fee: string; minDeposit: string }
}

async function fetchGoldenTicketOffer(
  accountServiceUrl: string,
): Promise<GoldenTicketOffer | null> {
  const info = await new AccountServiceClient(accountServiceUrl, {
    readOnly: true,
  }).domainInfo()
  const ticket = info.goldenTicket
  if (!ticket?.schedule) return null
  if (!isBaseUnits(ticket.threshold))
    throw new WalletError("unknown", "invalid golden ticket threshold")
  return { threshold: ticket.threshold, schedule: ticket.schedule }
}

export function pageTicketOffer(
  query: QueryFactory,
  accountServiceUrl: string,
): QueryEntry<GoldenTicketOffer | null> {
  return query<[], GoldenTicketOffer | null>("goldenTicketOffer", {
    load: () => fetchGoldenTicketOffer(accountServiceUrl),
    stale: 0,
    retry: { baseMs: 1_000, maxMs: 30_000 },
  })()
}

export type PageTicketOffer = ReturnType<typeof pageTicketOffer>

export interface TicketSignupFunding {
  burn: GoldenTicketQuote
  coverage?: GoldenTicketCoverage
}

export function ticketSignupFunding(args: {
  paylink?: bigint
  schedule: RegistrationSchedule
  proverTip: bigint
  withdrawalFee: bigint
}): TicketSignupFunding {
  const { paylink, schedule, proverTip, withdrawalFee } = args
  return {
    burn: goldenTicketBurn(schedule, proverTip, withdrawalFee),
    coverage:
      paylink === undefined
        ? undefined
        : goldenTicketCoverage(paylink, schedule, proverTip, withdrawalFee),
  }
}
