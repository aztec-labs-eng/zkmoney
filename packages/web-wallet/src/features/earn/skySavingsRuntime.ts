import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Network } from "@obsidion/core/constants"
import type { Fr } from "@aztec/aztec.js/fields"
import {
  apyFromSsr,
  createOxideTeeSignerSource,
  loadOxideManifestTuple,
  settleSavingsMove,
  type EarnSnapshot,
  type SavedSavingsMove,
  type SavingsMoveStore,
} from "@obsidion/front-core"
import {
  TokenService,
  readPortalWithdrawalState,
  readSkySavingsBinding,
  readSkySavingsValue,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { Address } from "viem"
import type { WebWalletConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient } from "../../config/oxideTuple"
import { validateSavingsDeployments } from "../../config/savingsConfig"

export interface SkySavingsRuntimeDeps {
  config: WebWalletConfig
  wallet: ObsidionWallet
  account: ObsidionAccount
  mainToken: TokenService
  /** Checked again after async reads, before any account-bound action. */
  isCurrent: () => boolean
}

/** Compose a pinned second asset. This does not enable a rail or submit a transfer. */
export async function prepareSkySavingsRuntime(deps: SkySavingsRuntimeDeps) {
  const { config, wallet, account } = deps
  const assertCurrent = () => {
    if (!deps.isCurrent()) throw new Error("Savings wallet context changed")
  }
  assertCurrent()
  if (config.network !== Network.TESTNET || config.l1ChainId !== 11155111)
    throw new Error("Live Savings is restricted to the staging test network")
  if (config.earnMockRail) throw new Error("Live Savings cannot use a mock build")
  if (!config.savingsLive) throw new Error("Live Savings is not enabled in this build")
  if (!config.savings) throw new Error("This wallet profile has no Savings asset")
  const [main, savings] = await Promise.all([
    getOxideTuple(config),
    loadOxideManifestTuple({ ...config.savings.profile, network: config.network }),
  ])
  assertCurrent()
  const factory = validateSavingsDeployments(
    main,
    savings,
    config.l1ChainId,
    config.profileRollupVersion,
    config.savings.factory,
  )
  const client = l1PublicClient(config)
  const binding = await readSkySavingsBinding(client, {
    factory,
    mainPortal: main.portal as Address,
    savingsPortal: savings.portal as Address,
    chainId: config.l1ChainId,
  })
  const tokenAddress = AztecAddress.fromStringUnsafe(savings.l2Token)
  assertCurrent()
  const token = await TokenService.create(wallet, account, tokenAddress)
  assertCurrent()

  const settling = new Map<string, Promise<Awaited<ReturnType<typeof settleSavingsMove>>>>()
  return {
    main,
    savings,
    binding,
    token,
    async connectSigner() {
      assertCurrent()
      const signer = await createOxideTeeSignerSource({
        l1RpcUrl: config.l1RpcUrl,
        l1Chain: config.l1Chain,
        getNode: () => wallet.node,
        getTokenAddress: async () => tokenAddress,
        getTuple: () => savings,
      }).load()
      assertCurrent()
      if (!signer) throw new Error("Savings co-signer is unavailable")
      token.setTeeSigner(signer)
    },
    async readSnapshot(): Promise<EarnSnapshot> {
      assertCurrent()
      const sharesAtomic = await token.getBalance()
      const [value, mainState, savingsState] = await Promise.all([
        readSkySavingsValue(client, binding.sharesToken, sharesAtomic),
        readPortalWithdrawalState(client, binding.mainPortal),
        readPortalWithdrawalState(client, binding.savingsPortal),
      ])
      assertCurrent()
      const readAt = Date.now()
      const apy = value.ssrRay === undefined ? undefined : apyFromSsr(value.ssrRay)
      return {
        position: {
          token: { l2Address: savings.l2Token, symbol: "sUSDS", decimals: 18 },
          sharesAtomic,
          valueAtomic: value.valueAtomic,
          sharePriceAtomic: value.sharePriceAtomic,
          readAt,
          live: true,
        },
        rate:
          value.ssrRay === undefined || apy === undefined || !Number.isFinite(apy)
            ? null
            : {
                ssrRay: value.ssrRay,
                apy,
                readAt,
              },
        health: {
          // Successful valuation does not establish whether Sky conversions are available.
          sky: "unknown",
          depositPortal: savingsState.frozen ? "frozen" : "ok",
          withdrawalPortal: mainState.frozen ? "frozen" : "ok",
          readAt,
        },
        hydrated: true,
      }
    },
    async settle(record: SavedSavingsMove, store: SavingsMoveStore, masterSecret: Fr) {
      const key = `${store.storageKey}:${record.id}`
      const existing = settling.get(key)
      if (existing) return existing
      const work = (async () => {
        await store.load()
        const saved = store.get(record.id)
        if (!saved) throw new Error("Savings move is not saved")
        record = saved
        assertCurrent()
        // Old deployment records require their own runtime; never settle against today's pin.
        const ctx = record.context
        if (
          ctx.chainId !== config.l1ChainId ||
          ctx.rollupVersion !== config.profileRollupVersion ||
          ctx.main.portal.toLowerCase() !== main.portal.toLowerCase() ||
          ctx.savings.portal.toLowerCase() !== savings.portal.toLowerCase() ||
          ctx.main.l2Token.toLowerCase() !== main.l2Token.toLowerCase() ||
          ctx.savings.l2Token.toLowerCase() !== savings.l2Token.toLowerCase() ||
          ctx.factory.toLowerCase() !== factory.toLowerCase()
        )
          throw new Error("Savings move belongs to a different deployment")
        const claimer = (service: TokenService) => async () => {
          assertCurrent()
          return service
        }
        const result = await settleSavingsMove(record.move, {
          publicClient: client,
          masterSecret,
          recipient: account.getAddress(),
          main: {
            portal: ctx.main.portal,
            fromBlock: BigInt(ctx.main.fromBlock),
            claimer: claimer(deps.mainToken),
          },
          savings: {
            portal: ctx.savings.portal,
            fromBlock: BigInt(ctx.savings.fromBlock),
            claimer: claimer(token),
          },
          onDeposit: async (move) => {
            assertCurrent()
            await store.reconcile(record.id, { deposit: move.deposit })
          },
        })
        assertCurrent()
        if (result.move !== record.move)
          await store.reconcile(record.id, {
            deposit: result.move.deposit,
            recovered: result.move.recovered,
            completedAt: result.move.deposit?.claimed
              ? record.completedAt ?? Date.now()
              : undefined,
          })
        return result
      })()
      settling.set(key, work)
      try {
        return await work
      } finally {
        settling.delete(key)
      }
    },
  }
}
