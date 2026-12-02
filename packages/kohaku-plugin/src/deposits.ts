/**
 * Brings swept SIPA deposits into the PXE: the scan reads the account's SIPA events and the portals'
 * deposits, and the claim runs `store_deposit` for each sweep whose L1→L2 message settled, which
 * writes the deposit's capsule hint into the PXE store. A deposit counts toward the balance only
 * once that hint is in the store.
 */
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import {
  claimSipaDeposits,
  createSipaDeposits,
  deploymentScanRange,
  deriveBootstrapKey,
  deriveStealthKey,
  mapRange,
  openDatabase,
  scanSipaDeposits,
  setupSipaDiscovery,
  type DatabaseBackend,
  type SipaClaimResult,
  type SipaRow,
  type SipaScanResult,
} from "@obsidion/front-core/headless"
import {
  DEFAULT_CONTRACTS,
  predictAccountAddressLocally,
  sipaNullifierHidingKey,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address, PublicClient } from "viem"
import type { KohakuKvStore } from "./kvStore"

/** A `DatabaseBackend` over one map of the store: the wallet's records persist beside the PXE's. */
export function kohakuDatabaseBackend(store: KohakuKvStore, name: string): DatabaseBackend {
  const map = store.openMap<string, string>(name)
  return {
    get: (key) => map.getAsync(key),
    getMany: (keys) => map.getManyAsync([...keys]),
    range: (prefix, opts) => mapRange(map, prefix, opts),
    apply: (ops) =>
      store.transactionAsync(async () => {
        for (const [key, value] of ops) {
          if (value === null) await map.delete(key)
          else await map.set(key, value)
        }
      }),
  }
}

export interface DepositSyncDeps {
  store: KohakuKvStore
  wallet: ObsidionWallet
  account: ObsidionAccount
  msk: Fr
  tuple: OxideEnvTuple
  rows: readonly SipaRow[]
  txAmountCap: (row: SipaRow) => Promise<bigint>
  l1: PublicClient
  l1ChainId: number
  tokenFor: (l2Token: string) => Promise<Pick<TokenService, "claimSweptDeposit">>
}

export function depositSync(deps: DepositSyncDeps) {
  const db = openDatabase(kohakuDatabaseBackend(deps.store, "zkmoney-wallet"))
  const records = createSipaDeposits({ db, account: true, now: Date.now })
  const recipient: AztecAddress = deps.account.getAddress()
  const stealthKey = deriveStealthKey(deps.msk)
  const recoveryAccount = predictAccountAddressLocally(
    deps.tuple.accountFactory as Address,
    deriveBootstrapKey(deps.msk).address,
  )
  let discovery: Promise<unknown> | undefined

  return async (): Promise<{ scan: SipaScanResult; claim: SipaClaimResult }> => {
    const { wallet, tuple, l1 } = deps
    discovery ??= (async () => {
      const { address: sponsorFpc } = await wallet.contractService.getContractRecord(
        DEFAULT_CONTRACTS.claimFpc,
      )
      await setupSipaDiscovery({
        pxe: wallet.pxe,
        node: wallet.node,
        scans: undefined as never,
        publicClient: l1,
        tuple,
        historical: true,
        ...(sponsorFpc ? { sponsorFpc } : {}),
      })
    })().catch((e) => {
      discovery = undefined
      throw e
    })
    await discovery
    const scan = await scanSipaDeposits({
      now: Date.now,
      publicClient: l1,
      wallet,
      node: wallet.node,
      masterNullifierHidingKey: await sipaNullifierHidingKey(deps.account),
      discover: true,
      store: records,
      db,
      tuple,
      recipient,
      stealthPublicKey: stealthKey.publicKey,
      recoveryAccount,
      rows: deps.rows,
      txAmountCap: deps.txAmountCap,
      l1ChainId: deps.l1ChainId,
      networkId: wallet.networkId,
      historyStartBlock: async (head) => (await deploymentScanRange(l1, tuple, head)).fromBlock,
    })
    const claim = await claimSipaDeposits({
      now: Date.now,
      store: records,
      node: wallet.node as never,
      recipient,
      tuple,
      rows: deps.rows,
      tokenServiceFor: deps.tokenFor,
    })
    return { scan, claim }
  }
}
