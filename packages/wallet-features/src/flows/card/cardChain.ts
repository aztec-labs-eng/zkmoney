/**
 * The `CardChain` port over the wallet's real session: the user's PXE, passkey signer and Oxide TEE
 * signer, through the sdk's `VaultService`. It fakes nothing: each call is an L2 transaction.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { WalletError } from "@obsidion/core/errors"
import { latestChainSeconds } from "@obsidion/front-core/headless"
import {
  scanVaults,
  VaultService,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
  type VaultHandle,
  type VaultVersion,
} from "@obsidion/sdk"
import type { RegisteredTeeSigner } from "@obsidion/sdk"
import { deriveVaultKeys } from "@obsidion/sdk"
import type { CardChain, TxResult } from "./cardPorts"

export interface CardChainDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  masterSecret: Fr
  /** The Card System's L2 account: a note sender in the user's PXE (platform facts). */
  cardSystem: AztecAddress
  /** The releases of the Vault, oldest first. The last one creates new Vaults. */
  versions(): Promise<readonly VaultVersion[]>
  tokenService: Pick<TokenService, "getTokenContract">
  teeSigner: RegisteredTeeSigner
  /** The token's single-move cap: `maxNoteAmount` of its immutables. */
  maxNoteAmount(): Promise<bigint>
}

export function createCardChain(deps: CardChainDeps): CardChain {
  const { wallet, account } = deps
  const registered = new Set<string>()
  const service = new VaultService({
    wallet,
    account: account.getAddress(),
    cardSystem: deps.cardSystem,
    token: async () => ({
      contract: await deps.tokenService.getTokenContract(),
      maxNoteAmount: await deps.maxNoteAmount(),
    }),
    teeSigner: deps.teeSigner,
    resolveUserSpendMetadata: await_(() => account.makeSpendMetadataResolver()),
    resolveUserDepositSpendMetadata: await_(() => account.makeDepositSpendMetadataResolver()),
  })

  async function ready(vault: VaultHandle): Promise<VaultHandle> {
    const key = vault.instance.address.toString()
    if (!registered.has(key)) {
      await service.register(vault)
      registered.add(key)
    }
    return vault
  }
  const done = async (sent: { txPromise: Promise<{ txHash: string }> }): Promise<TxResult> => {
    const { txHash } = await sent.txPromise
    return { txHash }
  }

  return {
    maxNoteAmount: deps.maxNoteAmount,
    l2Now: async () => BigInt(await latestChainSeconds(wallet.node)),
    scan: async () =>
      scanVaults({
        node: wallet.node,
        masterSecret: deps.masterSecret,
        versions: await deps.versions(),
      }),
    async handle(index) {
      const versions = await deps.versions()
      const version = versions[versions.length - 1]
      if (!version) throw new WalletError("invariant", "the wallet knows no Vault release")
      return service.handleFor(version, await deriveVaultKeys(deps.masterSecret, index))
    },
    register: async (vault) => void (await ready(vault)),
    async createAndFund(vault, units) {
      const result = await done(await service.createAndFund(vault, units))
      registered.add(vault.instance.address.toString())
      return result
    },
    topUp: async (vault, units) => done(await service.topUp(await ready(vault), units)),
    withdraw: async (vault, permit) => done(await service.withdraw(await ready(vault), permit)),
    requestExit: async (vault, units) => done(await service.requestExit(await ready(vault), units)),
    completeExit: async (vault, units) =>
      done(await service.completeExit(await ready(vault), units)),
    addCardCosigned: async (vault, permit) =>
      done(await service.addCardCosigned(await ready(vault), permit)),
    setCaps: async (vault, caps) =>
      done(
        await service.setCaps(await ready(vault), {
          perTxn: caps.perTxnCents,
          perDay: caps.perDayCents,
        }),
      ),
    recoverController: async (vault, nonce) =>
      done(await service.recoverController(await ready(vault), account.getAddress(), nonce)),
    readState: async (vault) => service.readState(await ready(vault)),
  }
}

/** A resolver that builds its target on first use: the account's resolvers are async to make. */
function await_<R extends (...args: never[]) => Promise<unknown>>(make: () => Promise<R>): R {
  return ((...args: Parameters<R>) => make().then((resolve) => resolve(...args))) as R
}
