/**
 * The card tab's wallet: the real pieces of the open session, the PXE wallet, the unlocked account and its
 * secret, the token and the TEE signer, handed to the card feature's entry point. Nothing is faked.
 */
import { loadCardVaultArtifact } from "@obsidion/contracts"
import { WalletError } from "@obsidion/core/errors"
import type { Session } from "@obsidion/front-core"
import { createCardWallet, type CardWallet } from "@obsidion/wallet-features/flows/card/createCardWallet"
import type { CardConfig } from "@obsidion/wallet-features/flows/card/cardConfig"

const randomNonce = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("")

/** Builds the card wallet for `session`. Rejects while the session has no unlocked account or no token. */
export async function openCardWallet(session: Session, config: CardConfig): Promise<CardWallet> {
  if (!session.account || !session.token) throw new WalletError("wallet.notReady", "no account session")
  const [wallet, account, tokenService, teeSigner, masterSecret] = await Promise.all([
    session.wallet.ready(),
    session.account.ready(),
    session.token.ready(),
    session.teeSigner.ready(),
    session.auth.getSecretKey(),
  ])
  if (!masterSecret) throw new WalletError("account.locked")
  const artifact = await loadCardVaultArtifact()
  return createCardWallet({
    wallet,
    account,
    masterSecret,
    tokenService,
    teeSigner,
    config,
    artifacts: [artifact],
    maxNoteAmount: async () => {
      const token = await tokenService.getTokenContract()
      const source = wallet.tokenImmutables
      if (!source) throw new WalletError("wallet.notReady", "the wallet reads no token immutables")
      return (await source(token.address)).maxNoteAmount
    },
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    nonce: randomNonce,
  })
}
