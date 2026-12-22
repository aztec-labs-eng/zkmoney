import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple, SourceGenerationSession } from "@obsidion/core/types"
import {
  creatorLinksFromRows,
  linkedActivity,
  markPaylinkMigrated,
  storedTransfers,
  type PageChainConfig,
  type PaylinkTransaction,
  type Transaction,
  type Session,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import {
  createTransferEventSource,
  discoverFrozenEscrows,
  PaylinkService,
  TokenService,
  type ContractService,
  type FrozenEscrow,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { isHistoricPaylinkRow } from "./historicResiduals"

const sessionChanged = () =>
  new WalletError("account.sessionChanged", "the session changed while the passkey prompt was open")

export interface LinkRows {
  storedTransfers: typeof storedTransfers
  linkedActivity: typeof linkedActivity
  markPaylinkMigrated: typeof markPaylinkMigrated
  creatorLinksFromRows: typeof creatorLinksFromRows
}

const FRONT_CORE_ROWS: LinkRows = {
  storedTransfers,
  linkedActivity,
  markPaylinkMigrated,
  creatorLinksFromRows,
}

export type LinkSession = Session & {
  sessionLock: <T>(fn: () => Promise<T>) => Promise<T>
  page: {
    config: Pick<PageChainConfig, "l1ChainId">
    platform: Pick<WalletPlatform, "session" | "storage">
  }
}

export async function sourceFrozenEscrows(o: {
  chain: { wallet: ObsidionWallet; account: ObsidionAccount }
  contractService: ContractService
  tuple: OxideEnvTuple
  masterSecret: Fr
  rows: Transaction[]
}): Promise<FrozenEscrow[]> {
  const { wallet, account } = o.chain
  const token = AztecAddress.fromStringUnsafe(o.tuple.l2Token)
  const tokenService = await TokenService.create(wallet, account, token)
  const { contractService } = o
  return discoverFrozenEscrows({
    paylinkService: new PaylinkService(wallet, account, tokenService, contractService),
    escrows: { wallet, contractService },
    events: createTransferEventSource({
      wallet,
      tokenAddress: o.tuple.l2Token,
      accountAddress: account.getAddress().toString(),
    }),
    account: account.getAddress(),
    masterSecret: o.masterSecret,
    hints: await creatorLinksFromRows(o.rows),
  })
}

export async function markRefundedSourceLinks(o: {
  session: SourceGenerationSession
  tuple: OxideEnvTuple
  current: OxideEnvTuple
  own: LinkSession
  linkRows?: LinkRows
}): Promise<void> {
  const { linkedActivity, markPaylinkMigrated } = o.linkRows ?? FRONT_CORE_ROWS
  const { platform } = o.own.page
  const refunded = await o.session.refundedLinks({
    tuple: o.tuple,
    paylinkRows: () =>
      sourceLinkRows({
        ...o,
        rows: () => linkedActivity(o.own.transfers, o.own.paylinks, o.own.operations),
      }),
  })
  if (!refunded.length) return
  await o.own.sessionLock(async () => {
    if (!platform.session.stillCommitted(o.own)) throw sessionChanged()
    const { paylinks } = o.own
    for (const txHash of refunded) await markPaylinkMigrated(txHash, paylinks)
  })
}

export async function sourceLinkRows(o: {
  tuple: OxideEnvTuple
  current: OxideEnvTuple
  own: LinkSession
  rows?: () => Promise<Transaction[]>
  linkRows?: LinkRows
}): Promise<Transaction[]> {
  const linkRows = o.linkRows ?? FRONT_CORE_ROWS
  const { platform } = o.own.page
  const checkSession = () => {
    if (!platform.session.stillCommitted(o.own)) throw sessionChanged()
  }
  checkSession()
  const since = Date.parse(o.current.timestamp)
  const rows = (await (o.rows ?? (() => browserRows(o.own, linkRows)))()).filter((row) =>
    isHistoricPaylinkRow(row as PaylinkTransaction, o.tuple, since),
  )
  checkSession()
  const onSource: Transaction[] = []
  for (const row of rows) {
    const [link] = await linkRows.creatorLinksFromRows([row])
    if (
      link &&
      link.chainId === o.own.page.config.l1ChainId &&
      link.rollupVersion === Number(o.tuple.rollupVersion)
    )
      onSource.push(row)
  }
  checkSession()
  return onSource
}

async function browserRows(session: LinkSession, linkRows: LinkRows): Promise<Transaction[]> {
  const { storedTransfers, linkedActivity } = linkRows
  const others = await session.page.platform.storage.account.readOtherDatabases(storedTransfers)
  const own = await linkedActivity(session.transfers, session.paylinks, session.operations)
  return [...own, ...(others.flat() as Transaction[])]
}
