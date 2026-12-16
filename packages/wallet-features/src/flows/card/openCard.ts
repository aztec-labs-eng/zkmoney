/**
 * The card feature of a session: the card session over the account's keys, and the commands that
 * send a Vault transaction. The session builds it when the card tab first reads it, so other
 * screens pay nothing for it.
 */
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { WalletError } from "@obsidion/core/errors"
import {
  deriveVaultSeed,
  openCardSession,
  type CardConfig,
  type CardSession,
  type PasskeySigner,
  type Operations,
  type Page,
  type QueryEntry,
  type QueryFactory,
  type Service,
} from "@obsidion/front-core/headless"
import {
  CardVaultService,
  type CardVaultConstants,
  type CardVaultHandle,
  type CardholderView,
  type ObsidionAccount,
  type ObsidionWallet,
  type RegisteredTeeSigner,
  type TokenService,
} from "@obsidion/sdk"

/** What the card feature reads of the session and its page. */
export interface CardHost {
  account: Service<ObsidionAccount> | null
  wallet: Service<ObsidionWallet>
  token: Service<TokenService> | null
  teeSigner: Service<RegisteredTeeSigner>
  operations: Operations
  assetsWanted: { set(wanted: boolean): void }
  /** Unix seconds at the L2 tip: a co-signature's expiry counts on it. */
  chainSeconds(): Promise<number>
  auth: {
    sessionKeys(): Promise<
      | { secretKey: Fr; authProvider: { getPubkeys(): Promise<[Uint8Array, Uint8Array]> } }
      | undefined
    >
    signMetadataChallenge(
      challenge: `0x${string}`,
      opts?: { signal?: AbortSignal },
    ): Promise<{
      signature: string
      webauthn: { authenticatorData: string; clientDataJSON: string }
    }>
  }
  page: Pick<Page, "now" | "prover" | "platform"> & {
    config: { cardApiUrl?: string }
    query: QueryFactory
  }
}

/** The card contracts' artifacts, loaded when the card tab first needs a Vault. */
export interface CardArtifacts {
  vault: ContractArtifact
  pca: ContractArtifact
  registry: ContractArtifact
}
export type CardArtifactSource = () => Promise<CardArtifacts | undefined>

/** What the commands need beside the card session: the Vault service for the program's constants. */
export interface CardVaults {
  /** The Vault service over the Card API's constants, and the Vault of one counter. */
  open(): Promise<{
    service: CardVaultService
    handle(index: number): Promise<CardVaultHandle>
  }>
}

export interface CardFeature {
  session: CardSession
  vaults: CardVaults
  host: CardHost
  /** A Vault's cardholder and the change it waits to apply. */
  cardholder: (vault: string) => QueryEntry<CardholderView>
  /** The account's private balance, which an add-funds sheet offers. */
  balance: QueryEntry<bigint>
}

const hexBytes = (hex: string): Uint8Array =>
  Uint8Array.from(hex.replace(/^0x/, "").match(/../g) ?? [], (b) => parseInt(b, 16))

const fieldBytes = (fr: Fr): Uint8Array => new Uint8Array(fr.toBuffer())

export function constantsOf(config: CardConfig): CardVaultConstants {
  return {
    token: AztecAddress.fromStringUnsafe(config.token),
    pca: AztecAddress.fromStringUnsafe(config.pca),
    recordRegistry: AztecAddress.fromStringUnsafe(config.recordRegistry),
    cosignerRegistry: AztecAddress.fromStringUnsafe(config.cosignerRegistry),
    rateCap: config.rateCap,
  }
}

/**
 * Gives the user's PXE what a Vault call reads: the PCA and the key registries, and the Card System
 * as a note sender, so the PXE finds the Vault's change notes. The node holds the instances.
 */
async function registerProgram(
  wallet: ObsidionWallet,
  constants: CardVaultConstants,
  artifacts: CardArtifacts,
  config: CardConfig,
): Promise<void> {
  const known: [AztecAddress, ContractArtifact][] = [
    [constants.pca, artifacts.pca],
    [constants.recordRegistry, artifacts.registry],
    [constants.cosignerRegistry, artifacts.registry],
  ]
  for (const [address, artifact] of known) {
    const instance = await wallet.node.getContract(address)
    if (!instance) throw new WalletError("card.vaultUnavailable", address.toString())
    await wallet.registerContract(instance, artifact)
  }
  if (config.cardSystem)
    await wallet.registerSender(AztecAddress.fromStringUnsafe(config.cardSystem))
}

export function openCard(host: CardHost, artifact: CardArtifactSource | undefined): CardFeature {
  const { page, auth } = host
  const accountOf = async () => {
    if (!host.account) throw new WalletError("account.locked")
    return host.account.ready()
  }
  /** The account's address, once its Service is ready: the Card API names the account by it. */
  const accountAddress = (): string => {
    const state = host.account?.get()
    if (state?.status !== "ready") throw new WalletError("account.locked")
    return state.value.getAddress().toString()
  }
  const passkey: PasskeySigner = {
    async publicKey() {
      const keys = await auth.sessionKeys()
      if (!keys) throw new WalletError("account.locked")
      const [x, y] = await keys.authProvider.getPubkeys()
      return { x: new Uint8Array(x), y: new Uint8Array(y) }
    },
    async sign(challenge, signal) {
      const hex = Array.from(challenge, (b) => b.toString(16).padStart(2, "0")).join("")
      const signed = await auth.signMetadataChallenge(`0x${hex}`, { signal })
      return {
        signature: hexBytes(signed.signature),
        authenticatorData: hexBytes(signed.webauthn.authenticatorData),
        clientDataJSON: new TextEncoder().encode(signed.webauthn.clientDataJSON),
      }
    },
  }

  /** The Vault service, built once the Card API's constants and the artifact are known. */
  let opened: ReturnType<CardVaults["open"]> | undefined
  const vaults: CardVaults = {
    open: () =>
      (opened ??= (async () => {
        const [account, wallet, token, tee, cfg, artifacts] = await Promise.all([
          accountOf(),
          host.wallet.ready(),
          host.token?.ready(),
          host.teeSigner.ready(),
          session.config.read(),
          artifact?.(),
        ])
        if (!artifacts || !token) throw new WalletError("card.vaultUnavailable")
        const constants = constantsOf(cfg)
        await registerProgram(wallet, constants, artifacts, cfg)
        const service = new CardVaultService(
          wallet,
          account,
          token,
          artifacts.vault,
          constants,
          tee,
        )
        const keys = await auth.sessionKeys()
        if (!keys) throw new WalletError("account.locked")
        return {
          service,
          handle: async (index: number) =>
            service.handle(await deriveVaultSeed(keys.secretKey, index)),
        }
      })().catch((e: unknown) => {
        opened = undefined
        throw e
      })),
  }

  /** The Vaults discovery derived, by address, for the existence check. */
  const handles = new Map<string, CardVaultHandle>()

  const session = openCardSession({
    apiUrl: page.config.cardApiUrl,
    fetch: (...args) => fetch(...args),
    now: page.now,
    account: () => accountAddress(),
    secretKey: async () => {
      const keys = await auth.sessionKeys()
      return keys && fieldBytes(keys.secretKey)
    },
    passkey: async () => passkey,
    accountInstance: async () => {
      const account = await accountOf()
      const wallet = await host.wallet.ready()
      const { instance } = await wallet.getContractMetadata(account.getAddress())
      // The dev Card System's resolver reads the address and the passkey key from these fields. The Aztec resolver,
      // which recomputes them from the instance and its constructor arguments, is not built (run c6, SH-SFR-17).
      const { x, y } = await passkey.publicKey()
      const hex = (b: Uint8Array) =>
        `0x${Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("")}`
      return {
        ...(JSON.parse(
          JSON.stringify(instance, (_, v: unknown) => (typeof v === "bigint" ? v.toString() : v)),
        ) as Record<string, unknown>),
        address: account.getAddress().toString(),
        passkeyX: hex(x),
        passkeyY: hex(y),
      }
    },
    random: (n) => crypto.getRandomValues(new Uint8Array(n)),
    chain: {
      async vaultAt(index) {
        const { handle } = await vaults.open()
        const vault = await handle(index)
        handles.set(vault.address.toString(), vault)
        return { address: vault.address.toString() }
      },
      // The node holds an instance once it is published. Before that, the PXE knows the Vault from
      // its initialization.
      async exists(address) {
        const wallet = await host.wallet.ready()
        if ((await wallet.node.getContract(AztecAddress.fromStringUnsafe(address))) !== undefined)
          return true
        const handle = handles.get(address)
        if (!handle) return false
        const { service } = await vaults.open()
        await service.register(handle)
        return service.isDeployed(handle)
      },
    },
    query: page.query,
  })

  /** The account's cardholder state in a Vault, read from the Vault's notes. */
  const cardholder = page.query<[string], CardholderView>("card.cardholder", {
    load: async (vault) => {
      const { service, handle } = await vaults.open()
      const found = (await session.vaults.read()).find(
        (v) => v.address.toLowerCase() === vault.toLowerCase(),
      )
      if (!found) throw new WalletError("card.vaultUnavailable", vault)
      const h = await handle(found.index)
      await service.register(h)
      return service.readCardholder(h)
    },
    stale: 30_000,
  })

  const balance = page.query<[], bigint>("card.balance", {
    load: async () => {
      if (!host.token) throw new WalletError("account.locked")
      return (await host.token.ready()).getBalance()
    },
    stale: 10_000,
  })()

  return { session, vaults, host, cardholder, balance }
}
