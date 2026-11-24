import { Network } from "@obsidion/core/constants"
import { claimRecord, type RegistrationTerms } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import type { WebWalletConfig } from "../../config/env"
import { useSession } from "../../session/session"
import errorWords from "../../errors/catalog.copy"

/** Why a ticket signup cannot go on: its renewed quote is not one the link can pay. */
export const PAYLINK_TICKET_REFUSED_MESSAGE = errorWords["registration.ticketRefused"]

/** A ticket signup that goes on without its ticket: the network paused them before it was redeemed. */
export const PAYLINK_TICKET_PAUSED_MESSAGE =
  "paylink tickets are paused right now, so the tag is at its usual price. Your payment is claimed once you enter the wallet."

export function useRegistrationTerms(
  account: string | undefined,
  tag?: string,
): RegistrationTerms | null {
  return useStore(
    useSession().registrations.view,
    (view) => claimRecord(view.records, account, tag)?.terms ?? null,
  )
}

/** Where the deposit is sent, for copy: the L1 by name, or the sandbox's local chain. */
export function depositChainLabel(config: WebWalletConfig): string {
  return config.network === Network.SANDBOX ? "the sandbox L1" : config.l1Chain.name
}
