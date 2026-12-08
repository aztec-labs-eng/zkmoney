/** The card ports of a Page whose profile names the card services. */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { WalletError } from "@obsidion/core/errors"
import {
  fixed,
  httpCardholderService,
  DEPLOYED_SANDBOX_KYC_PROOF,
  SANDBOX_KYC_PROOF,
  unavailableCardIdentity,
  unavailableCardVaults,
  type CardholderService,
  type CardPorts,
  type CardVaults,
  type Session,
} from "@obsidion/front-core"
import { registerSponsoredFeePaymentMethod } from "@obsidion/sdk"
import type { CardConfig } from "../config/env"

/** What the vault port reads of the page: the open session. */
export interface CardVaultSource {
  session(): Session | null
}

/**
 * The HTTP adapter over the card services. A sandbox profile's zkPassport step gives the proof its
 * false KYC verifier accepts; any other profile has no zkPassport step yet. The vault port works
 * on a sandbox profile that names the card addresses: there the SponsoredFPC pays each vault call.
 * Any other profile refuses each vault call until a deployment has a fee path for them.
 */
export function httpCardPorts(
  card: CardConfig,
  caller: () => string | undefined,
  source: CardVaultSource,
): CardPorts {
  const cardholder = httpCardholderService(card, {
    fetch: (input, init) => fetch(input, init),
    caller,
  })
  return {
    cardholder: fixed("cardholder", cardholder),
    vaults: fixed(
      "cardVaults",
      card.sandbox && card.vault
        ? sessionCardVaults(card.vault, cardholder, source)
        : unavailableCardVaults(),
    ),
    identity: fixed(
      "cardIdentity",
      card.sandbox
        ? {
            // A build for a deployed sandbox names its API (VITE_CARD_API_URL); the local one does not.
            proof: async () =>
              import.meta.env.VITE_CARD_API_URL ? DEPLOYED_SANDBOX_KYC_PROOF : SANDBOX_KYC_PROOF,
          }
        : unavailableCardIdentity(),
    ),
  }
}

/**
 * The vaults of the open session's account. The first vault call of a session loads the card
 * package and builds the account's vault service.
 */
function sessionCardVaults(
  addresses: NonNullable<CardConfig["vault"]>,
  cardholder: CardholderService,
  source: CardVaultSource,
): CardVaults {
  const built = new WeakMap<Session, Promise<CardVaults>>()

  const build = async (session: Session): Promise<CardVaults> => {
    const { account, token } = session
    if (!account || !token) throw new WalletError("account.locked")
    // The token and its TEE signer build only once a view wants the assets.
    session.assetsWanted.set(true)
    const [vault, wallet, user, tokenService] = await Promise.all([
      import("@obsidion/front-core/card-vault"),
      session.wallet.ready(),
      account.ready(),
      token.ready(),
      session.teeSigner.ready(),
    ])
    const service = vault.createCardVaultService({
      wallet,
      account: user,
      tokenService,
      async masterSecretKey() {
        const keys = await session.auth.sessionKeys()
        if (!keys) throw new WalletError("account.locked")
        return keys.secretKey
      },
      cardOf: vault.hashReapCard,
      registry: AztecAddress.fromStringUnsafe(addresses.registry),
      cardService: AztecAddress.fromStringUnsafe(addresses.cardServiceAccount),
      feePaymentMethod: await registerSponsoredFeePaymentMethod(wallet.pxe),
    })
    return vault.createCardVaults({
      service,
      cardholder: async () => cardholder,
      db: session.db,
    })
  }

  const vaults = (): Promise<CardVaults> => {
    const session = source.session()
    if (!session) return Promise.reject(new WalletError("account.locked"))
    let open = built.get(session)
    if (!open) {
      open = build(session)
      open.catch(() => built.delete(session))
      built.set(session, open)
    }
    return open
  }

  return {
    read: async (cardId) => (await vaults()).read(cardId),
    setUp: async (cardId) => (await vaults()).setUp(cardId),
    deposit: async (cardId, amount) => (await vaults()).deposit(cardId, amount),
    withdraw: async (cardId, amount) => (await vaults()).withdraw(cardId, amount),
  }
}
