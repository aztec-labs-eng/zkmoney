// The Card client: the user flows of the zk.money Card feature over the User Gateway and a Vault chain.
// Framework-free. It holds no state beyond the session and the account's keys.
import { WalletError } from "@obsidion/core/errors"
import {
  CardApi,
  type ApplicationInput,
  type CardRow,
  type CardState,
  type PasskeySigner,
} from "./cardApi"
import { cardHashOf, deriveVaultSecrets, signRecovery, type VaultSecrets } from "./cardKeys"
import { createDetailsSession } from "./cardSecrets"
import type { VaultChain, VaultPolicy, VaultView } from "./vaultChain"

/** Caps of a new Vault, in cents. */
export const DEFAULT_CAPS: Omit<VaultPolicy, "locked"> = {
  perTxnCap: 100_000n,
  perDayCap: 500_000n,
}

export interface CardClientOptions {
  api: CardApi
  chain: VaultChain
  /** The account secret (MSK). It stays in the app. */
  msk: bigint
  /** The account's stable L1 identity. */
  oxideAccount: string
  passkey: PasskeySigner
  /** The provider's name, as `GET /config` gives it. */
  provider: string
  /** The provider's RSA key for card details; absent only against the simulator. */
  providerPublicKeyPem?: string
  /** Waits between polls. The app passes the Page clock; a test passes a fake. */
  sleep: (ms: number) => Promise<void>
}

export interface FoundVault {
  secrets: VaultSecrets
  view: VaultView
}

export interface CardSummary {
  state: CardState
  live: CardRow | undefined
  vault: VaultView | undefined
  /** Cents the card can spend now: final tokens and card credit, minus shortfall and open authorizations. */
  available: bigint
  cardCredit: bigint
  pending: bigint
}

const real = (s: CardState) => s.cards.find((c) => c.status !== "cancelled")

export class CardClient {
  private l2Address: string | undefined
  private readonly sleep: (ms: number) => Promise<void>

  constructor(private readonly o: CardClientOptions) {
    this.sleep = o.sleep
  }

  private get controller(): string {
    if (this.l2Address === undefined) throw new WalletError("card.notReady", "not signed in")
    return this.l2Address
  }

  /** Signs in with one passkey of the account. */
  async signIn() {
    this.l2Address = (await this.o.api.signIn(this.o.oxideAccount, this.o.passkey)).l2Address
  }

  apply(input: ApplicationInput) {
    return this.o.api.apply(input)
  }

  /** The application and card status. A card shows "delayed" when approved but not issued. */
  status() {
    return this.o.api.application()
  }

  /** Polls until the live card is issued. */
  async waitForCard(opts: { attempts?: number; everyMs?: number } = {}): Promise<CardRow> {
    for (let i = 0; i < (opts.attempts ?? 60); i++) {
      const live = real(await this.o.api.card())
      if (live?.providerCardId) return live
      await this.sleep(opts.everyMs ?? 1000)
    }
    throw new WalletError("card.notReady", "the card is not issued")
  }

  /** Scans Vault indexes 0, 1, 2 ... until no Vault exists. */
  async discoverVaults(probeCards?: bigint[]): Promise<FoundVault[]> {
    const found: FoundVault[] = []
    for (let index = 0; ; index++) {
      const secrets = await deriveVaultSecrets(this.o.msk, index)
      const view = await this.o.chain.read(secrets, probeCards)
      if (view === undefined) return found
      found.push({ secrets, view })
    }
  }

  /**
   * Deploys the next Vault, adds the live card and registers the Vault with the Card System. Run it once per
   * card: it returns the existing Vault when the card already has one.
   */
  async registerVault(
    opts: { keepKeys?: boolean; caps?: Omit<VaultPolicy, "locked"> } = {},
  ): Promise<FoundVault> {
    const controller = this.controller
    const live = await this.liveIssuedCard()
    const cardHash = await this.cardHash(live)
    const found = await this.discoverVaults([cardHash])
    let vault = found.find(
      (v) => v.view.controller !== "" && BigInt(v.view.controller) === BigInt(controller),
    )
    if (vault === undefined) {
      const secrets = await deriveVaultSecrets(this.o.msk, found.length)
      await this.o.chain.deploy({
        secret: secrets.secret,
        controller,
        recoveryKey: secrets.recoveryKey,
        policy: opts.caps ?? DEFAULT_CAPS,
      })
      vault = { secrets, view: (await this.o.chain.read(secrets, [cardHash])) as VaultView }
    }
    if (!vault.view.cards.includes(cardHash)) {
      await this.o.chain.addCard(vault.view.address, cardHash, 0n)
      vault = { ...vault, view: (await this.o.chain.read(vault.secrets, [cardHash])) as VaultView }
    }
    await this.o.api.registerVault({
      address: vault.view.address,
      secret: vault.secrets.secret,
      keepKeys: opts.keepKeys === true,
    })
    return vault
  }

  /** Sends a private deposit from the account to the Vault. It counts toward available funds once final. */
  async fund(amount: bigint) {
    const { view } = await this.vault()
    await this.o.chain.deposit(view.address, amount)
  }

  /** The card, its Vault and the money figures. */
  async card(): Promise<CardSummary> {
    const state = await this.o.api.card()
    const found = await this.discoverVaults()
    const vault = found[found.length - 1]?.view
    const pending = state.pending.reduce((n, p) => n + p.amount, 0n)
    const tokens = vault?.tokensFinal ?? 0n
    const credit = vault?.credit ?? 0n
    const shortfall = vault?.shortfall ?? 0n
    const spendable = tokens + credit - shortfall - pending
    return {
      state,
      live: real(state),
      vault,
      available: spendable > 0n ? spendable : 0n,
      cardCredit: credit,
      pending,
    }
  }

  /** Card number, expiry check value and the rest, decrypted here. The Card System never sees them. */
  async details(): Promise<{ pan: string; cvc: string }> {
    const session = await createDetailsSession(
      this.o.providerPublicKeyPem === undefined
        ? { insecureDev: true }
        : { publicKeyPem: this.o.providerPublicKeyPem },
    )
    const reply = await this.o.api.secrets(session.sessionId)
    return {
      pan: await session.decrypt(reply.encryptedPan),
      cvc: await session.decrypt(reply.encryptedCvc),
    }
  }

  /** Locks at the Card System now, then on the Vault, which refuses debits after the policy delay. */
  async lock() {
    await this.o.api.lock()
    const { view } = await this.vault()
    await this.o.chain.setPolicy(view.address, { ...view.policy, locked: true })
  }

  async unlock() {
    await this.o.api.unlock()
    const { view } = await this.vault()
    await this.o.chain.setPolicy(view.address, { ...view.policy, locked: false })
  }

  async setCaps(caps: Omit<VaultPolicy, "locked">) {
    const { view } = await this.vault()
    await this.o.chain.setPolicy(view.address, { ...caps, locked: view.policy.locked })
  }

  /**
   * Replaces the card: the Card System cancels it and issues a new one. Then the app adds the new card to
   * the Vault, which retires the old one, and registers the Vault again.
   */
  async replace(opts: { attempts?: number; everyMs?: number } = {}): Promise<CardRow> {
    const old = await this.liveIssuedCard()
    const oldHash = await this.cardHash(old)
    await this.o.api.replace()
    let fresh: CardRow | undefined
    for (let i = 0; i < (opts.attempts ?? 60) && fresh === undefined; i++) {
      const c = real(await this.o.api.card())
      if (c?.providerCardId && c.id !== old.id) fresh = c
      else await this.sleep(opts.everyMs ?? 1000)
    }
    if (fresh === undefined) throw new WalletError("card.notReady", "the new card is not issued")
    const vault = await this.vault()
    await this.o.chain.addCard(vault.view.address, await this.cardHash(fresh), oldHash)
    await this.o.api.registerVault({
      address: vault.view.address,
      secret: vault.secrets.secret,
      keepKeys: false,
    })
    return fresh
  }

  /** The fast exit: the Card System co-signs, then the Vault pays out in one transaction. */
  async withdrawFast(amount: bigint, recipient: string) {
    const { view } = await this.vault()
    const cosign = await this.o.api.cosign(amount, recipient)
    await this.o.chain.withdrawFast(view.address, {
      amount,
      recipient,
      cosignature: {
        nonce: cosign.nonce,
        expiresAt: cosign.expiresAt,
        signature: cosign.signature,
      },
    })
  }

  /** The exit that needs no Labs service: a request that completes after 42 days. */
  async withdrawIndependent(amount: bigint) {
    const { view } = await this.vault()
    await this.o.chain.requestWithdrawal(view.address, amount)
  }

  /**
   * Recovery on a new device with only the account secret. It signs in, finds the Vaults from the MSK, takes
   * back control of each Vault whose controller is not the account's current address, and registers the
   * Vault of the live card again.
   */
  async recover(
    opts: { keepKeys?: boolean } = {},
  ): Promise<{ vaults: FoundVault[]; recovered: string[] }> {
    const controller = BigInt(this.controller)
    const vaults = await this.discoverVaults()
    const recovered: string[] = []
    for (const v of vaults) {
      if (BigInt(v.view.controller) === controller) continue
      const nonce = BigInt(
        `0x${Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(31))).toString("hex")}`,
      )
      const signature = await signRecovery(
        v.secrets.recoverySecret,
        BigInt(v.view.address),
        controller,
        nonce,
      )
      await this.o.chain.recoverControl(v.view.address, {
        newController: this.controller,
        nonce,
        signature,
      })
      recovered.push(v.view.address)
    }
    const live = real(await this.o.api.card())
    const latest = (await this.discoverVaults()).at(-1)
    if (live?.providerCardId && latest) {
      await this.o.api.registerVault({
        address: latest.view.address,
        secret: latest.secrets.secret,
        keepKeys: opts.keepKeys === true,
      })
    }
    return { vaults: await this.discoverVaults(), recovered }
  }

  private async liveIssuedCard(): Promise<CardRow> {
    const live = real(await this.o.api.card())
    if (!live?.providerCardId) throw new WalletError("card.notReady", "no issued card")
    return live
  }

  private cardHash(card: CardRow) {
    return cardHashOf(this.o.provider, card.providerCardId as string)
  }

  /** The newest Vault, which holds the live card. */
  private async vault(): Promise<FoundVault> {
    const found = (await this.discoverVaults()).at(-1)
    if (found === undefined) throw new WalletError("card.notReady", "no Vault")
    return found
  }
}
