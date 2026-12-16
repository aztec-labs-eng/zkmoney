/**
 * The card tab's wallet: the real pieces of the open session, the PXE wallet, the unlocked account and its
 * secret, the token and the TEE signer, handed to the card feature's entry point. Nothing is faked.
 */
import { loadCardVaultArtifact } from "@obsidion/contracts"
import { WalletError } from "@obsidion/core/errors"
import { service, type Service, type Session } from "@obsidion/front-core"
import type { CardConfig } from "@obsidion/wallet-features/flows/card/cardConfig"
import {
  createCardWallet,
  type CardWallet,
} from "@obsidion/wallet-features/flows/card/createCardWallet"

const randomNonce = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("")

/**
 * The card wallet of `session` as a Service: it builds once the wallet, the account, the token and the TEE
 * signer are ready, and its first read of the Card System runs before it is ready.
 */
export function cardWalletService(session: Session, config: CardConfig): Service<CardWallet> {
  const { account, token } = session
  if (!account || !token) throw new WalletError("wallet.notReady", "no account session")
  return service(
    "card",
    { from: [session.wallet, account, token, session.teeSigner], retry: "manual" },
    async ([wallet, acct, tokenService, teeSigner]) => {
      const masterSecret = await session.auth.getSecretKey()
      if (!masterSecret) throw new WalletError("account.locked")
      const card = createCardWallet({
        wallet,
        account: acct,
        masterSecret,
        tokenService,
        teeSigner,
        config,
        artifacts: [await loadCardVaultArtifact()],
        maxNoteAmount: async () => {
          const tokenContract = await tokenService.getTokenContract()
          const source = wallet.tokenImmutables
          if (!source)
            throw new WalletError("wallet.notReady", "the wallet reads no token immutables")
          return (await source(tokenContract.address)).maxNoteAmount
        },
        now: session.page.now,
        pace: session.page.pace,
        nonce: randomNonce,
        // The card facts ring in the bell. `record` keeps the first word of a fact, so a reload rings none twice.
        notify: async (events) => {
          for (const event of events) await session.notifications.record(event)
        },
      })
      await card.controller.refresh()
      return card
    },
  )
}
