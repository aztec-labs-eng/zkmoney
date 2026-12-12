/** The card flow over a real session: its Card API client, chain port and operation runner. */
import { nextOperationId } from "@obsidion/sdk"
import {
  CardClient,
  type CardClientConfig,
  type Page,
  type Session,
} from "@obsidion/front-core/headless"
import type { CardConfig } from "../../card/cardConfig"
import { flowCancelled } from "../../operations/flowCancelled"
import { runOperation } from "../../operations/operations"
import { openCardChain, type CardChain, type CardChainSession, type OpenedCard } from "./cardChain"
import { openCardFlow, type CardFlow, type CardFlowDeps } from "./cardFlow"

/** What the card flow reads of a session: its chain parts, its operations and its page. */
export type CardSession = CardChainSession &
  Pick<Session, "operations"> & {
    page: Pick<Page, "prover" | "now" | "platform">
  }

type Client = CardFlowDeps["client"]

/**
 * A client whose session key arrives when the account unlocks: each call waits for the opened card
 * code, which holds the MSK-derived key, then goes to the one real client.
 */
export function lazyCardClient(
  opened: () => Promise<OpenedCard>,
  config: Pick<CardClientConfig, "cardApiUrl" | "vaultApiUrl">,
): Client {
  let real: Promise<CardClient> | undefined
  const client = () =>
    (real ??= opened().then(
      ({ sessionSigner }) => new CardClient({ ...config, signer: sessionSigner }),
    ))
  return {
    apply: async (kyc) => (await client()).apply(kyc),
    application: async () => (await client()).application(),
    issueCard: async (requestId, replaces) => (await client()).issueCard(requestId, replaces),
    cards: async () => (await client()).cards(),
    lock: async (cardId) => (await client()).lock(cardId),
    unlock: async (cardId) => (await client()).unlock(cardId),
    details: async (cardId, sessionId) => (await client()).details(cardId, sessionId),
    config: async () => (await client()).config(),
    register: async (cardId, body) => (await client()).register(cardId, body),
    vault: async (vault) => (await client()).vault(vault),
    withdraw: async (vault, amount) => (await client()).withdraw(vault, amount),
    history: async (vault) => (await client()).history(vault),
    vaults: async () => (await client()).vaults(),
  }
}

/** The flow's deps over `session`. The card code loads when a command first needs the chain. */
export function cardDepsOf(session: CardSession, config: CardConfig): CardFlowDeps {
  let opened: Promise<OpenedCard> | undefined
  const open = () => {
    opened ??= openCardChain(session, config)
    opened.catch(() => (opened = undefined))
    return opened
  }
  const cancelled = flowCancelled(session.page.platform)
  return {
    config,
    client: lazyCardClient(open, config),
    chain: async (): Promise<CardChain> => (await open()).chain,
    run: (summary, fn) =>
      runOperation(
        session,
        cancelled,
        { operationId: nextOperationId("send"), flow: "card", summary },
        fn,
      ),
    now: session.page.now,
    cancelled,
  }
}

export function openCardFlowOf(session: CardSession, config: CardConfig): CardFlow {
  return openCardFlow(cardDepsOf(session, config))
}
