/**
 * The Settings recovery's read of a token stranded at one of this wallet's deposit addresses: it
 * finds the address's record, seeding a registration's or a previous version's where none is kept,
 * and reads what the address still holds of the token, or of ETH.
 */
import {
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  erc20Abi,
  formatUnits,
  type Address,
  type BaseError,
  type Hex,
  type PublicClient,
} from "viem"
import {
  claimRefusalReason,
  healRegistrationDeposits,
  isNameBlocked,
  isNameReserved,
  isNativeEth,
  NATIVE_ETH,
  signNameClaim,
  registrationCandidates,
  seedRegistrationCandidates,
  type CandidatePage,
  type RegistrationFacts,
  type RegistrationSeedStores,
  type SipaDeposit,
  type SipaFundingToken,
  type openSipaKeys,
} from "@obsidion/front-core/headless"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import { findPreviousVersionDeposit } from "./previousVersionSipa"

/** What opens the account's chain on a retired tuple, for the previous version's lookups. */
export type OpenSourceChain = Parameters<typeof findPreviousVersionDeposit>[2]
import {
  findFrozenDeposit,
  type FrozenDeposit,
  type FrozenDepositSession,
} from "./frozenDepositRefund"
import copy from "../../deposit/recovery/sipaRecovery.copy"
import type { SipaAddresses } from "./sipaAddresses"

/** What the Settings recovery needs for a token stranded at one of this wallet's deposit addresses. */
export interface StrandedToken {
  record: SipaDeposit
  token: SipaFundingToken
  balance: string
}

/** A previous version's deposit address whose sweep waits in that version's frozen portal. */
export interface StrandedFrozenDeposit {
  record: SipaDeposit
  frozen: FrozenDeposit
}

/** What the read takes of the session: its deposit addresses, registrations and keys. */
export type StrandedSession = FrozenDepositSession &
  RegistrationSeedStores & {
    page: RegistrationFacts & CandidatePage
    sipaKeys: ReturnType<typeof openSipaKeys> | null
    sipaAddresses: SipaAddresses | null
  }

/**
 * Without `previousVersion`, searches the resolver's addresses on this version from daily nonce
 * `resolverFrom`, and a search that stops short fails with `recovery.currentSearchIncomplete`.
 * `previousVersion` instead looks on the previous Aztec generation, as this account: it opens the
 * account's chain on a retired tuple. Its resolver search starts at `resolverFrom`, and one that
 * stops short fails with `recovery.searchIncomplete`. Either failure's `data.searched` is where the
 * search resumes.
 */
export async function readStrandedToken(
  session: StrandedSession,
  sipa: Address,
  token: Address,
  networkId: string,
): Promise<StrandedToken>
export async function readStrandedToken(
  session: StrandedSession,
  sipa: Address,
  token: Address,
  networkId: string,
  previousVersion: OpenSourceChain | undefined,
  resolverFrom?: number,
): Promise<StrandedToken | StrandedFrozenDeposit>
export async function readStrandedToken(
  session: StrandedSession,
  sipa: Address,
  token: Address,
  networkId: string,
  previousVersion?: OpenSourceChain,
  resolverFrom?: number,
): Promise<StrandedToken | StrandedFrozenDeposit> {
  const { config } = session.page
  const stored = async () => (await session.sipaDeposits.get(sipa)) ?? null
  // A registration address has a deposit record only once one is seeded: from this device's
  // registration record, else re-derived from the master secret and the wallet's name.
  const ok = () => true
  const failed = () => false
  const healed = await healRegistrationDeposits(session, session.page, networkId).then(ok, failed)
  let record = await stored()
  const rederived =
    record !== null ||
    (await rederiveRegistrationDeposit(session, session.page, networkId, sipa).then(ok, failed))
  if (!record) record = await stored()
  // A locked account cannot search: its addresses read as unchecked, not as no deposit.
  const ownSlots = session.sipaKeys?.get().status === "ready" ? session.sipaAddresses : null
  const from = resolverFrom ?? 0
  let resume: number | undefined
  // A later band follows a first search, from 0, that read the account's own addresses already.
  // An address from before this version is not one its resolver handed out.
  const search = async (slots: SipaAddresses) => {
    if (from === 0 && (await slots.recordShown(sipa))) return
    if (!previousVersion) resume = await slots.searchResolverShown(sipa, from)
  }
  const searched = record !== null || (!!ownSlots && (await search(ownSlots).then(ok, failed)))
  if (!record) record = await stored()
  if (!record && previousVersion) {
    resume = await findPreviousVersionDeposit(session, sipa, previousVersion, from).catch(
      (error: unknown) => {
        console.warn("[sipaRecovery] previous version lookup failed:", error)
        throw new WalletError("recovery.previousVersionUnreadable")
      },
    )
    record = await stored()
  }
  if (!record) {
    const checked = healed && rederived && searched
    // An address at a nonce the search has not reached may still be this account's.
    if (checked && resume !== undefined)
      throw new WalletError(
        previousVersion ? "recovery.searchIncomplete" : "recovery.currentSearchIncomplete",
        undefined,
        { data: { searched: String(resume) } },
      )
    throw new WalletError(
      !checked
        ? "recovery.addressesUnchecked"
        : previousVersion
        ? "recovery.noDepositAnyVersion"
        : "recovery.noDeposit",
    )
  }
  if (record.l1ChainId !== config.l1ChainId) {
    throw new WalletError("recovery.otherNetwork")
  }
  if (!record.messageSecret) {
    throw new WalletError("recovery.detailsPendingRetry")
  }
  const client = session.page.chain.l1Client()
  if (isNativeEth(token)) return await readStrandedEth(client, record, sipa)
  const erc20 = { address: token, abi: erc20Abi } as const
  const balance = await client
    .readContract({ ...erc20, functionName: "balanceOf", args: [sipa] })
    .catch((err: unknown) => {
      const answered = !!(err as Partial<BaseError>).walk?.(
        (e) =>
          e instanceof ContractFunctionZeroDataError || e instanceof ContractFunctionRevertedError,
      )
      throw new WalletError(answered ? "recovery.notErc20" : "recovery.tokenUnread", undefined, {
        cause: err,
      })
    })
  if (balance === 0n) {
    const frozen = previousVersion
      ? await findFrozenDeposit(session, record, previousVersion)
      : null
    if (frozen) return { record, frozen }
    throw new WalletError("recovery.depositEmpty")
  }
  const [symbol, decimals] = await Promise.all([
    bestEffort("recovery.notErc20", client.readContract({ ...erc20, functionName: "symbol" })),
    bestEffort("recovery.notErc20", client.readContract({ ...erc20, functionName: "decimals" })),
  ])
  // Recovery needs only the address; without decimals the amount cannot be shown, so it reads "All".
  return {
    record,
    token: {
      address: token,
      symbol: symbol ?? copy.stranded.unknownSymbol,
      decimals: decimals ?? 18,
    },
    balance: decimals === undefined ? copy.stranded.unknownBalance : formatUnits(balance, decimals),
  }
}

/** What `sipa` holds of ETH, which only an account's deposit address can recover. */
async function readStrandedEth(
  client: Pick<PublicClient, "getBalance">,
  record: SipaDeposit,
  sipa: Address,
): Promise<StrandedToken> {
  if (!record.origin || record.origin.protocol === "legacy-eoa")
    throw new WalletError("recovery.ethUnsupported")
  const balance = await client.getBalance({ address: sipa }).catch((err: unknown) => {
    throw new WalletError("recovery.tokenUnread", undefined, { cause: err })
  })
  if (balance === 0n) throw new WalletError("recovery.noEth")
  return { record, token: NATIVE_ETH, balance: formatUnits(balance, NATIVE_ETH.decimals) }
}

/**
 * Seeds this wallet's registration addresses, as on a device with no registration record. A claim's
 * fee is the last try for `sipa`; a refused claim means this name's address is not found.
 */
async function rederiveRegistrationDeposit(
  own: RegistrationSeedStores,
  page: CandidatePage,
  networkId: string,
  sipa: Address,
) {
  const identity = own.identity.get().value
  const secret = await own.auth.getSecretKey()
  if (!identity?.handle || !secret) return
  const l2Address = identity.address as Hex
  const c = await registrationCandidates(
    page,
    networkId,
    secret,
    identity.handle,
    l2Address,
    own.sipaDeposits,
  )
  const seeded = await seedRegistrationCandidates(c)
  if (seeded.some((a) => a.toLowerCase() === sipa.toLowerCase())) return
  const claim = await signNameClaim(c.deps.accountService, secret, l2Address, {
    nameHash: c.nameHash,
    userAddress: c.owner,
  }).catch((err: unknown) => {
    if (isNameReserved(err) || isNameBlocked(err)) return undefined
    if (claimRefusalReason(err) === "name_registered") return undefined
    throw err
  })
  const fee = claim?.terms ? BigInt(claim.terms.fee) : undefined
  if (fee !== undefined && !c.fees.includes(fee)) await seedRegistrationCandidates(c, [fee])
}
