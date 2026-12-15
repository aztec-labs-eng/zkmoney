import { loadContractArtifact } from "@aztec-labs/aztec.js/abi"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { WalletError } from "@obsidion/core/errors"
import { accountKitOf, memoryStore, type Session } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { RAIL_REGISTERED } from "@obsidion/sdk"
import { createCardApi } from "../../card/cardApi"
import type { CardConfig } from "../../card/cardConfig"
import {
  createCardController,
  INITIAL_CARD_STATE,
  type CardController,
  type CardViewState,
} from "../../card/cardController"
import { identityProof } from "../../card/identityProof"
import { createCardVaultClient } from "../../card/vaultClient"
import { createWalletVaultChain } from "../../card/walletVaultChain"
import { useScreenFlow, type ScreenFlow } from "../parts/useScreenFlow"

/** Caps of a new Vault, in tokens: the program ceiling is the most a card spends in 30 days. */
const DEFAULT_CAPS = { perTxn: 2_500n * 10n ** 18n, perDay: 10_000n * 10n ** 18n }

/** The card controller over the open session. Each flow loads the account's kit when it runs. */
export function openCardController(session: Session, config: CardConfig): CardController {
  let artifact: ReturnType<typeof loadContractArtifact> | undefined
  const kit = async () => accountKitOf(session)
  const chain = createWalletVaultChain({
    session,
    kit,
    async loadArtifact() {
      if (!config.vaultArtifactUrl) {
        throw new WalletError("card.notReady", "No Vault artifact URL is configured")
      }
      artifact ??= loadContractArtifact(await (await fetch(config.vaultArtifactUrl)).json())
      return artifact
    },
    async sendTokens(to, rawAmount) {
      const k = await kit()
      const sponsor = await session.page.sponsors.context({ ...k, session }, RAIL_REGISTERED)
      const resolveSpendMetadata = await k.account.makeSpendMetadataResolver()
      const sent = await k.tokenService.sendTokenSponsored(to, rawAmount.toString(), sponsor, {
        useRawAmount: true,
        resolveSpendMetadata,
        userAccount: k.account,
      })
      return { txHash: sent.txHash }
    },
  })
  return createCardController(
    {
      msk: async () => {
        const secret = await session.auth.getSecretKey()
        if (!secret) throw new WalletError("wallet.notReady", "the account secret is locked")
        return secret
      },
      accountAddress: async () => (await kit()).account.getAddress().toString(),
      createApi: (key) =>
        createCardApi({
          baseUrl: config.apiUrl,
          nowSeconds: () => Math.floor(session.page.now() / 1000),
          fetch: (url, init) => fetch(url, init),
          key,
        }),
      createVault: (wiring) =>
        createCardVaultClient(chain, { randomField: () => Fr.random(), wiring }),
      identityProof: identityProof(config.devIdentity),
      providerPublicKey: config.providerPublicKey,
      defaultCaps: DEFAULT_CAPS,
      notify: (notice) =>
        void session.notifications.record({
          id: notice.id,
          at: notice.at * 1000,
          kind: "card",
          data: { what: notice.what, ...(notice.amount ? { amount: notice.amount } : {}) },
        }),
    },
    memoryStore<CardViewState>(INITIAL_CARD_STATE),
  )
}

/** The card screen's controller and its state; it loads when the screen shows. */
export function useCardController(
  session: Session,
  config: CardConfig,
): { controller: CardController; state: CardViewState } {
  const flow = useScreenFlow({ session, config }, (latest) => {
    const controller = openCardController(latest().session, latest().config)
    return { controller, start: () => void controller.load() } satisfies ScreenFlow & {
      controller: CardController
    }
  })
  return { controller: flow.controller, state: useStore(flow.controller.state) }
}
