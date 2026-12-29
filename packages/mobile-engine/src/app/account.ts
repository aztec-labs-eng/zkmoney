// Accounts over the booted wallet: what sign-in reads the chain through, the account in the PXE,
// its token and what it pays.
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Pace } from "@obsidion/core/cadence"
import type { Network } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import { loadOxideManifestTuple } from "@obsidion/core/oxide"
import type { BackupKeyCreation, OxideEnvTuple } from "@obsidion/core/types"
import {
  createOxideL1Reader,
  createOxideTeeSignerSource,
  accountContacts,
  currentRegistration,
  derived,
  drawTag,
  isLogoutBlockedByRegistration,
  probeNameAvailability,
  balanceMoving,
  loadedRegistrations,
  loadRecords,
  railPendingOf,
  memoryStore,
  recordUnder,
  rerootPending,
  rotationView,
  savedRotations,
  registrationUiState,
  sponsoredRailPending,
  within,
  type BackupRotationRecord,
  type ReadonlyStore,
  type Usage,
} from "@obsidion/front-core/headless"
import type { WebXmtpEnv } from "@obsidion/front-core/opfs"
import type { PasskeyCreation } from "@obsidion/passkey-web"
import {
  TokenService,
  deriveMskFromPrfOutput,
  isPaylinkKeyAccount,
  readClaimFpcIdentityCatalog,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { resolveSignInTag } from "@obsidion/wallet-features/flows/contacts/registryResolution"
import { lookupPasskeyByTag } from "@obsidion/wallet-features/flows/onboarding/findPasskeyByTag"
import { claimTag } from "@obsidion/wallet-features/flows/onboarding/oxideOnboarding"
import { ticketSignupCommitted } from "@obsidion/wallet-features/flows/paylink/ticketContinuation"
import { settleTicketClaim } from "@obsidion/wallet-features/flows/paylink/ticketSignup"
import { registrationOwed } from "@obsidion/wallet-features/flows/registration/openRegistration"
import { defineChain, parseUnits, type Address, type PublicClient } from "viem"
import type { NativeSign, PhoneKeyHost } from "../platform/host"
import type { SignUpPasskeys } from "../platform/mobilePlatform"
import type { SecondKey } from "../platform/secondKey"
import type { KeptAccount, PasskeyAssertion, PhoneKeySignIn, SignUpPasskey } from "../protocol"
import { requestFromContact } from "@obsidion/wallet-features/flows/contacts/contactPay"
import {
  cancelRequestById,
  declineRequestById,
  remindRequestById,
} from "@obsidion/wallet-features/flows/contacts/requestActions"
import { feedSources } from "@obsidion/wallet-features/flows/feedSources"
import { readsBridgeFills } from "@obsidion/wallet-features/flows/bridgeFillDetectors"
import { shortRequestLink } from "@obsidion/wallet-features/flows/requests/shortRequestLink"
import { selectAssetUnits } from "@obsidion/wallet-features/flows/token/assetUnits"
import { openActivity } from "./activity"
import { investChart, investDepositGate, investMarket, openInvest, readInvest } from "./invest"
import { openSavings, savingsFeedContext, unlistedHoldings } from "./savings"
import { openNotifications } from "./notifications"
import { openContacts } from "./contacts"
import { openDeposits } from "./deposits"
import { openInvestDeposits } from "./investDeposit"
import { quoteInvestWithdrawal } from "./investWithdraw"
import type { FoundAccount, OpenedAccount } from "./engine"
import type { Lifecycle } from "./lifecycle"
import type { ClaimAccount } from "./linkClaim"
import { retiredRollupsOf, type SourceRollup } from "./retiredRollups"
import { readScan } from "./scan"
import type { PaymentStage } from "./paymentStage"
import { bridgedSession } from "./bridged"
import { openPayments, paylinkUrl } from "./payments"
import { openQueued } from "./queued"
import { openAccountSession, type MobilePage } from "./session"
import {
  byOpening,
  listedPasskeys,
  phoneKeySignIn,
  signIn,
  type SignInChain,
  type SignedIn,
} from "./signIn"
import {
  accountPhoneKey,
  accountSigner,
  listed,
  phoneKeysFor,
  phoneKeySlot,
  sealSecondKey,
} from "./phoneKey"
import { answerFacts, passkeyFacts, protectionOf } from "./protection"
import { phoneKeyAttempts } from "./phoneKeyAdds"
import { quoteSavingsMove } from "./savingsMove"
import { exportTransferChecks } from "./transferCheck"
import {
  arrivalCommit,
  fasterOfferView,
  isEtherfiAddress,
  quoteWithdrawal,
  quoteWithdrawalArrival,
  savedEtherfi,
  withdrawCoins,
  withdrawNetworks,
  type EtherfiReads,
  type PayoutReads,
} from "./withdraw"

/** The booted wallet and what named its chain. */
export interface WalletContext {
  wallet: ObsidionWallet
  /** For the reads a sign-in waits on: it gives up within seconds. */
  l1: PublicClient
  l1RpcUrl: string
  nodeUrl: string
  network: Network
  l1ChainId: number
  /** The rollup version the boot checks settled on. */
  rollupVersion: string
  /** The web wallet a link the account makes opens in. */
  linkOrigin: string
  /** The config profile's earlier generations, whose rollups an account may not have left. */
  sourceRollups: readonly SourceRollup[]
  /** The XMTP network the config profile names, which each account's client joins. */
  xmtpEnv: WebXmtpEnv
  /** What each account's Session reads of the page. */
  page: MobilePage
  /** Keeps what a sign-up's creation reported of its passkey, which the account's registration records. */
  signUps: Pick<SignUpPasskeys, "keep">
}

/** The page's own primitives, which every reader and store here is built over. */
export interface PageDeps {
  now: () => number
  pace: Pace
  /** Whether the app is in front: the page's polls pause while it is not. */
  visible: ReadonlyStore<boolean>
  /** Runs work while the app holds background time for it. */
  backgroundWork: Lifecycle["backgroundWork"]
  /** The domain the account's passkeys belong to. */
  rpId: string
  sign?: NativeSign
  /** The phone key, which signs in place of the passkey when the account lists it. */
  phoneKey?: PhoneKeyHost
  /** Hears the account's signer, which moves the payment's stage. */
  payment: Pick<PaymentStage, "hear" | "holdsTasks">
  /** Where the page's events and the reports a flow sends go. */
  usage: Usage
  /** The page's own origin, whose scripts' frames a report keeps. */
  origin: string
}

/** Past the minute one connect is given: the service waits without end for a deployment that names no enclave. */
const TEE_READY_MS = 90_000

/** The Session's token wraps main's, built already, so only a build that keeps failing waits this long. */
const TOKEN_READY_MS = 30_000

/** How long past the account's opening its record may take to say where its passkeys live. */
const RECORD_GRACE_MS = 1_000

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** Where the page keeps the key set of the new account at `address`, which its sign-up saved. */
const savedKeySetKey = (address: string) => `keySet/${address.toLowerCase()}`

/** A saved key set, or none when the record is missing or unreadable. */
function savedKeySet(saved: string | undefined): string[][] {
  if (!saved) return []
  try {
    const keys: unknown = JSON.parse(saved)
    return Array.isArray(keys) && keys.every((key) => typeof key === "string") ? [keys] : []
  } catch {
    return []
  }
}

const required = <K extends keyof OxideEnvTuple>(tuple: OxideEnvTuple, field: K) => {
  const value = tuple[field]
  if (!value) throw new WalletError("config.invalid", `the Oxide deployment names no ${field}`)
  return value
}

/**
 * Whether the PXE holds an account other than `found`'s. The one-key accounts its own keys derive
 * are its own: a rotated account pays its sponsored batches through the one that holds its ClaimFPC
 * note, which the PXE then holds.
 */
export async function holdsOtherAccount(
  held: readonly string[],
  found: Pick<SignedIn, "msk" | "address" | "passkeys">,
  deriveAddress: SignInChain["deriveAddress"],
): Promise<boolean> {
  const others = held.filter((other) => !same(other, found.address))
  if (others.length === 0) return false
  const own =
    found.passkeys.length < 2
      ? []
      : await Promise.all(found.passkeys.map((key) => deriveAddress(found.msk, [key])))
  return others.some((other) => !own.some((address) => same(address, other)))
}

/** What opens an account: a sign-in's or a sign-up's find, or what the app kept of one. */
type OpenedWith = Pick<SignedIn, "msk" | "pubkeyHex" | "passkeys" | "backup" | "byPhoneKey"> & {
  passkey?: SignUpPasskey
}

/** What the app keeps of an account a sign-in opened, by which `reopen` opens it again. */
export const keptOf = (
  found: OpenedWith,
  opened: Pick<KeptAccount, "address" | "tag" | "credentialId">,
): KeptAccount => ({
  version: 1,
  msk: found.msk.toString(),
  pubkeyHex: found.pubkeyHex,
  passkeys: found.passkeys,
  ...opened,
  ...(found.backup && { backup: found.backup }),
  ...(found.passkey && { passkey: found.passkey }),
  ...(found.byPhoneKey && { byPhoneKey: found.byPhoneKey }),
})

/**
 * `kept` moved to the key set a saved rotation switched it to: the set's address, and the passkey
 * that signed in, as the set's root, beside the added key. Null while no switch is saved.
 */
export function movedKept(
  records: readonly BackupRotationRecord[],
  kept: KeptAccount,
): KeptAccount | null {
  const { plan, backup } =
    records.find((r) => r.reroot?.switched && r.plan && !same(r.plan.address, kept.address)) ?? {}
  if (!plan || !backup) return null
  return { ...kept, address: plan.address, passkeys: [kept.pubkeyHex, backup.pubkeyHex] }
}

/** The phases where a key's add has ended. */
const ADD_ENDED: readonly string[] = ["done", "recovered", "conflict"]
/** The phases before an add's funding can have gone out. */
const UNFUNDED: readonly string[] = ["created", "signed", "published"]

type SavedAdds = { records: readonly BackupRotationRecord[]; loaded: boolean; failed: boolean }

/**
 * Whether a key's add on this phone runs on the account at `address`, the one it leaves or the key
 * set's: its funding has gone out and it has yet to end. Until then the account's signer reports
 * the passkey that signed in, which the add reads as the account's root, and a log out keeps the
 * records the add goes on from: nothing else moves the balance to the key set's account. An add
 * stopped for the person still runs, since its recovery reads the same records. Records the page
 * can't read hold nothing here.
 */
export function addingKey(view: SavedAdds, address: string): boolean {
  if (!view.loaded || view.failed) return false
  return view.records.some((r) => {
    const phase = r.phase === "attention" ? r.suspended ?? r.phase : r.phase
    return (
      !ADD_ENDED.includes(r.phase) &&
      (r.fundings.length > 0 || !UNFUNDED.includes(phase)) &&
      (!r.rotation ||
        same(r.rotation.builtOver.l2Address, address) ||
        (!!r.plan && same(r.plan.address, address)))
    )
  })
}

/** Whether a key's add runs on a Session's account, by its identity and its saved adds. */
export function addRunsOn(session: {
  identity: ReadonlyStore<{ value: { address: string } | null }>
  backupRotations: { view: ReadonlyStore<SavedAdds> } | null
}): boolean {
  const identity = session.identity.get().value
  const view = session.backupRotations?.view.get()
  return !!identity && !!view && addingKey(view, identity.address)
}

/** Signs accounts in on `ctx`'s wallet. */
/** How long a paylink's sign-up waits for the account's saved registrations. */
const REGISTRATIONS_MS = 60_000

export function openAccounts(ctx: WalletContext, page: PageDeps) {
  const { wallet, l1, network, l1ChainId } = ctx
  const contracts = wallet.contractService
  const { chain } = ctx.page

  const deriveAddress: SignInChain["deriveAddress"] = async (msk, passkeys) =>
    (await wallet.deriveAccountAddress(msk, passkeys)).toString()
  /** The accounts the PXE holds. A paylink the page read leaves its escrow's keys there, and is none. */
  const heldAccounts = async () =>
    (await wallet.pxe.getRegisteredAccounts())
      .filter(({ address }) => !isPaylinkKeyAccount(wallet, address))
      .map(({ address }) => address.toString())
  const byTag = (tag: string) =>
    lookupPasskeyByTag(tag, { page: ctx.page, resolveTag: resolveSignInTag })
  /**
   * The passkeys the account under `tag` names by id on Ethereum, with where the account record
   * sealed under `msk` says each lives. The two reads run together, and the record has until the
   * account has `opened` and a moment more.
   */
  const passkeysOf = async (tag: string, msk: Fr, opened: Promise<unknown>) => {
    const stop = new AbortController()
    const record = bestEffort("unknown", recordUnder(ctx.page.recoveryLogs, msk, stop.signal))
    try {
      const read = await byTag(tag)
      return listedPasskeys(read, await byOpening(record, opened, RECORD_GRACE_MS))
    } finally {
      stop.abort()
    }
  }

  /**
   * What names an account on Ethereum, for this rollup alone, what this phone already holds, and
   * the rollups an account may not have upgraded from.
   */
  const signInChain = async (
    tuple: OxideEnvTuple,
    held: readonly string[],
  ): Promise<SignInChain> => {
    const { rollupVersion } = ctx
    const bindings = await readClaimFpcIdentityCatalog(wallet, contracts)
    return {
      deriveAddress,
      identity: {
        reader: createOxideL1Reader(l1),
        registry: required(tuple, "registry") as Address,
        rollupVersion,
        catalog: bindings.map((binding) => ({
          fpcAddress: binding.fpcAddress,
          accountFactory: binding.accountFactory as Address,
          namePortal: binding.namePortal as Address,
          rollupVersion,
        })),
      },
      ensDomain: required(tuple, "ensDomain"),
      held,
      byTag,
      retiredRollups: () =>
        retiredRollupsOf(tuple, ctx.sourceRollups, {
          listed: () => chain.retiredRollupSources.read(),
          load: (pin) => loadOxideManifestTuple({ ...pin, network: ctx.network }),
        }),
      webWallet: ctx.linkOrigin,
    }
  }

  /**
   * The account in the PXE, with its token. A fresh PXE holds no token immutables, and reads a
   * balance of zero without them. `credentialId` names the passkey that signed in. A phone key the
   * account lists signs its payments in that passkey's place, while Face ID or the fingerprints
   * that made it stay the same. `second` is a sign-up's second key, which the registration installs.
   */
  const open = async (
    tuple: OxideEnvTuple,
    found: OpenedWith,
    tag: string,
    credentialId: string,
    second?: SecondKey,
  ): Promise<OpenedAccount> => {
    const { backup } = found
    const own = { pubkey: found.pubkeyHex, sign: page.sign }
    // The account's phone key sits in its own slot on this phone.
    const phone = page.phoneKey && { host: page.phoneKey, slot: await phoneKeySlot(found.msk) }
    /** Whether a key's add runs on the account, once its Session reads its records. */
    let addRuns = () => false
    const signerOver = (passkeys: readonly string[]) =>
      accountSigner(passkeys, own, phone, page.payment.hear, () => addRuns())
    const provider = signerOver(found.passkeys)
    const account = await wallet.createObsidionAccount(found.msk, provider)
    const recipient = account.getAddress()

    const mainToken = required(tuple, "l2Token")
    await wallet.ensureTokenImmutablesStored(contracts, AztecAddress.fromStringUnsafe(mainToken))
    const main = await TokenService.create(wallet, account)
    const { symbol, decimals } = await main.fetchTokenInformation()
    const teeSignerSource = createOxideTeeSignerSource({
      l1RpcUrl: ctx.l1RpcUrl,
      l1Chain: defineChain({
        id: l1ChainId,
        name: "L1",
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: { default: { http: [ctx.l1RpcUrl] } },
      }),
      tuple: chain.oxideTuple,
      outOfDate: chain.outOfDate,
    })
    const resolveTag = (tag: string) => chain.resolveTag(tag, { fresh: false, signIn: false })
    const sessionStart = ctx.page.now()
    const session = await openAccountSession(ctx.page, {
      account,
      token: main,
      keys: { secretKey: found.msk, authProvider: provider },
      teeSignerSource,
      tag,
      sync: {
        display: { symbol, decimals },
        resolveTag,
        linkFor: (params) => paylinkUrl(ctx.linkOrigin, params),
      },
      passkey: {
        credentialId,
        pubkeyHex: found.pubkeyHex,
        passkeys: found.passkeys,
        ...(backup && { backup }),
      },
      signerOver,
      xmtpEnv: ctx.xmtpEnv,
      held: page.payment.holdsTasks,
      ...(second && { second }),
    })
    addRuns = () => addRunsOn(session)
    // Exports the background transfer-check bundle to the native host after each sync.
    const l1CacheKey = `acct/transferCheckL1/${account.getAddress().toString().toLowerCase()}`
    const stopTransferChecks = exportTransferChecks({
      account,
      token: AztecAddress.fromStringUnsafe(mainToken),
      node: wallet.node,
      pxe: wallet.pxe,
      nodeUrl: ctx.nodeUrl,
      ...(ctx.page.config.nodeApiKey && { nodeApiKey: ctx.page.config.nodeApiKey }),
      decimals,
      contacts: async () => accountContacts(session).all(),
      l1Url: ctx.l1RpcUrl,
      l1Head: () => ctx.page.chain.l1Client().getBlockNumber(),
      deployment: () => ctx.page.chain.oxideDeployment.read(),
      deposits: () => session.sipaDeposits.byRecipient(account.getAddress().toString()),
      withdrawals: () => session.withdrawals.all(),
      moves: () => session.moves.open(),
      lastL1Store: {
        get: () => ctx.page.database.get(l1CacheKey),
        set: (value) => ctx.page.database.write(async (w) => w.put(l1CacheKey, value)),
      },
    })
    const { teeSigner } = session
    // The TEE signer connects as the account opens, as the web wallet's does once it boots, so the
    // first payment does not wait for it between its confirm and its passkey.
    session.assetsWanted.set(true)
    // The web's route gate asks this before a payment too. The answer for an account already
    // subscribed stays known for the session, and the sponsor's contract stays registered.
    void sponsoredRailPending({ session, wallet, account, contractService: contracts })
    const connected = async () => {
      // A payment connects now, where the service would wait out its backoff after a failure.
      if (teeSigner.get().status === "failed") teeSigner.retry()
      return within(teeSigner.ready(), "TEE signer", { ms: TEE_READY_MS })
    }
    const book = accountContacts(session)
    const claim: ClaimAccount = { session, deps: { rollupAddress: wallet.networkId, session } }
    const payments = openPayments({
      account,
      token: main,
      resolveTag,
      tag,
      networkId: wallet.networkId,
      linkOrigin: ctx.linkOrigin,
      requests: session.requests,
      askContact: async (request, signal) => {
        if (session.token)
          await within(session.token.ready(), "token", { ms: TOKEN_READY_MS, signal })
        await requestFromContact(session, request, signal)
      },
      shortLink: (request) => shortRequestLink(session, request),
      now: page.now,
    })

    const moveTiming = ctx.page.savingsMoveTiming()
    const savingsFeed = savingsFeedContext(
      ctx.page.chain.holdings,
      ctx.page.chain.spotHoldings,
      ctx.page.chain.savingsPrices,
      session.savingsLine,
      derived([session.balances.view], (view) => view.readAt),
      ctx.page.config.holdings,
    )
    const units = derived([ctx.page.chain.spotHoldings], (assets) =>
      selectAssetUnits(assets, ctx.page.config.investCopy),
    )
    const activity = openActivity({
      // Every row, where the Session's own feed lists Home's newest.
      feed: feedSources(session.feedBase, session.accountSync.transactions),
      registrations: session.registrations.view,
      wallet,
      account,
      tag,
      network,
      nodeUrl: ctx.nodeUrl,
      links: ctx.page.platform.links,
      contacts: book,
      // Until the features document is read, the page can't tell a bridge's fill from a transfer.
      readsFills: readsBridgeFills(ctx.page.config) || ctx.page.config.featuresUnread,
      ensName: ctx.page.chain.ensName,
      clock: ctx.page.wallClock,
      chainClock: ctx.page.chainClock,
      savings: savingsFeed,
      moveTiming,
      units,
      previousAccount: session.savedPreviousAccount.address,
    })
    const savings = openSavings(
      session.milestones,
      session.savingsLine,
      activity.arriving,
      ctx.page.config.holdingCopy,
      moveTiming,
      ctx.page.wallClock,
      sessionStart,
      unlistedHoldings(ctx.page.chain.holdings, ctx.page.config.holdings),
    )
    const invest = openInvest(
      session.milestones,
      session.investLine,
      session.balances.view,
      ctx.page,
      investDepositGate(session),
      ctx.page.config.invest,
      ctx.page.config.investCopy,
    )
    const investLine = (id: string) => invest.view.get().lines.find((line) => line.id === id)
    const investDeposits = openInvestDeposits(
      session,
      tag,
      account.getAddress().toString(),
      ctx.page.depositTokens("deposit"),
      ctx.page.chain.spotAssets,
      ctx.page.config.investCopy,
      page.backgroundWork,
    )
    const contacts = openContacts({
      book,
      transactions: session.accountSync.transactions,
      // A save commits to what a fresh manifest names, as the web wallet's does.
      resolveFresh: (tag) => chain.resolveTag(tag, { fresh: true, signIn: false }),
    })

    // The account's keys stay the same for the page's life: an add's switch reloads it.
    const phoneKey = phone && (await accountPhoneKey(phone.host, phone.slot, found.passkeys))
    const phoneKeyListed = listed(found.passkeys, phoneKey?.pubkey)
    const notifications = openNotifications(
      session,
      ctx.page,
      activity.asks,
      activity.asked,
      units,
      {
        attempts: derived([rotationView(session)], (view) => phoneKeyAttempts(view.records)),
        phoneKeyListed,
      },
    )
    const kept = keptOf(found, { address: recipient.toString(), tag, credentialId })
    const rotations = session.backupRotations
    const etherfi: EtherfiReads = { book, etherfiVerdict: ctx.page.etherfiVerdict }
    const payout: PayoutReads = {
      arrival: (...ask) => arrivalCommit(ctx.page.swapQuote, ...ask),
      coins: async (recipient) =>
        withdrawCoins(await ctx.page.chain.oxideTuple.read(), await savedEtherfi(book, recipient)),
      etherfi: (recipient) => isEtherfiAddress(etherfi, recipient),
    }
    return {
      ...payments,
      running: session.operations.running,
      seconds: ctx.page.seconds,
      activity,
      notifications,
      contacts,
      deposits: openDeposits(session, tag, account.getAddress().toString(), page.backgroundWork),
      savings: savings.view,
      invest: invest.view,
      readInvest: () => readInvest({ ...ctx.page, spotAssets: ctx.page.chain.spotAssets }),
      investChart: (ask) =>
        investChart({ ...ctx.page, spotAssets: ctx.page.chain.spotAssets }, ask),
      investMarket: (ask) =>
        investMarket(
          { ...ctx.page, spotAssets: ctx.page.chain.spotAssets },
          ctx.page.config.investCopy,
          ask,
        ),
      investDeposit: investDeposits.deposit,
      investDeposits: investDeposits.view,
      quoteInvestWithdrawal: (ask) => quoteInvestWithdrawal({ session, line: investLine }, ask),
      fasterOffer: fasterOfferView(session.fasterOffer, ctx.page.seconds),
      bridged: bridgedSession(session, {
        prepare: connected,
        feesTooHigh: ctx.page.highFees.aboveCap,
        tag,
        networkId: wallet.networkId,
        screener: ctx.page.screener,
        decimals,
        book,
        madeLink: activity.madeLink,
        payout,
        investLine,
      }),
      requests: {
        declineRequest: ({ id }) => declineRequestById(session, id),
        cancelRequest: ({ id }) => cancelRequestById(session, id),
        remindRequest: ({ id }) => remindRequestById(session, id, tag, mainToken),
      },
      feesTooHigh: ctx.page.highFees.aboveCap,
      quoteWithdrawal: (to) =>
        quoteWithdrawal(
          {
            chain: ctx.page.chain,
            withdrawals: session.withdrawals.list,
            etherfi,
            bridge: ctx.page.bridge,
            activity: ctx.page.l1AddressActivity,
          },
          to,
        ),
      withdrawNetworks: () => withdrawNetworks(ctx.page),
      quoteWithdrawalArrival: ({ amount, ...ask }) =>
        quoteWithdrawalArrival(payout.arrival, ask, parseUnits(amount, decimals)),
      quoteSavingsMove: (ask) => quoteSavingsMove(session, ask),
      address: recipient.toString(),
      tag,
      kept,
      ...(phoneKey && phoneKeyListed && { phoneKeySlot: phoneKey.slot }),
      ...(phone && { phone }),
      moved: rotations
        ? derived([rotations.view], (view) => movedKept(view.records, kept))
        : memoryStore<KeptAccount | null>(null).readonly,
      moving: derived([rotationView(session), session.identity], (view, identity) =>
        balanceMoving(view.records, identity.value?.address),
      ),
      // Records or an identity not read yet, or unreadable, may hold a running add.
      adding: derived(
        [rotationView(session), session.identity],
        (view, identity) =>
          !view.loaded ||
          view.failed ||
          !identity.loaded ||
          identity.failed ||
          (!!identity.value && addingKey(view, identity.value.address)),
      ),
      addRuns: derived([rotationView(session), session.identity], (view, identity) =>
        view.loaded && !view.failed && identity.loaded && !identity.failed
          ? !!identity.value && addingKey(view, identity.value.address)
          : undefined,
      ),
      // Records not read yet, or unreadable, hold what the switch would leave behind, as on the web.
      switching: derived([rotationView(session), session.identity], (view, identity) => {
        const saved = savedRotations(view)
        return typeof saved === "string" || rerootPending(saved, identity.value?.address)
      }),
      protection: () =>
        protectionOf({
          ...kept,
          ...(phone && { phoneKey: phone }),
          byTag: () => lookupPasskeyByTag(tag, { page: ctx.page, resolveTag: resolveSignInTag }),
        }),
      readScan: async (text) =>
        readScan(text, {
          ownTag: tag,
          ownL2Address: recipient.toString(),
          contacts: await book.all(),
        }),
      balance: session.accountSync.balance,
      registering: derived([session.registrations.view, session.identity], () =>
        isLogoutBlockedByRegistration(session),
      ),
      registrationOwed: registrationOwed(session),
      railPending: derived([session.railPending], (rail) => {
        const waiting = railPendingOf(rail)
        return !!waiting && waiting.pending !== "read-error"
      }),
      unregistered: derived([session.registrations.view, session.identity], () => {
        if (isLogoutBlockedByRegistration(session)) return false
        const address = session.identity.get().value?.address.toLowerCase()
        const now = session.page.now()
        const records = loadedRegistrations(session.registrations).filter(
          (r) => r.l2Address.toLowerCase() === address,
        )
        return records.length > 0 && records.every((r) => registrationUiState(r, now) !== "none")
      }),
      refresh: session.accountSync.refresh,
      claim,
      queued: await openQueued(session.db),
      async claimTag(grantToken, onStage, ticket) {
        if (grantToken) session.signup.stashDrawnGrant(tag, grantToken)
        const keys = {
          account,
          secretKey: found.msk,
          authProvider: provider,
          pubkeyHex: `0x${found.pubkeyHex}`,
        }
        const { askRules } = ctx.page.platform.registrationAsks
        if (ticket) {
          // A resumed sign-up may have saved its registration, which the link's claim pays.
          await within(loadRecords(session.registrations.view), "registrations", {
            ms: REGISTRATIONS_MS,
          })
          if (ticketSignupCommitted(session, ticket.fragment)) return
          // The link pays the tag, by its ticket or the tag's own price, and its claim pays the
          // registration with the burn.
          const outcome = await claimTag(
            askRules,
            session,
            tag,
            keys,
            ctx.page.config,
            wallet,
            onStage,
            false,
            undefined,
            undefined,
            ticket,
            undefined,
            "ticket",
          )
          if (outcome.kind === "pending") await settleTicketClaim(session, outcome)
          return
        }
        // A drawn tag comes with its grant at the earned price. A tag the person picked has none, and
        // is priced as a chosen name, which the account's first deposit pays.
        await claimTag(
          askRules,
          session,
          tag,
          keys,
          ctx.page.config,
          wallet,
          onStage,
          !!grantToken,
          undefined,
          undefined,
          null,
          undefined,
          grantToken ? "random" : "paid",
        )
        // The tag is settled once claimed, so its registration's address may be broadcast.
        const owed = currentRegistration(loadedRegistrations(session.registrations))
        if (owed) await session.confirmTag(owed)
      },
      close() {
        stopTransferChecks()
        savings.close()
        invest.close()
        investDeposits.close()
        notifications.close()
        session.close()
      },
    }
  }

  return {
    async find(assertion: PasskeyAssertion): Promise<FoundAccount> {
      const tuple = await chain.oxideTuple.read()
      const held = await heldAccounts()
      // A sign-in without the saved sets still finds every account L1 lists.
      const saved =
        (await bestEffort("unknown", ctx.page.database.getMany(held.map(savedKeySetKey)))) ?? []
      const found = await signIn(
        {
          ...(await signInChain(tuple, held)),
          phoneKeys: (msks) => phoneKeysFor(page.phoneKey, msks),
          keySets: saved.flatMap(savedKeySet),
        },
        assertion,
      )
      return {
        stale: await holdsOtherAccount(held, found, deriveAddress),
        ...(found.tag && { tag: found.tag }),
        name: found.name,
        open: (tag) =>
          open(tuple, { ...found, passkey: answerFacts(assertion) }, tag, assertion.credentialId),
        passkeys: (tag, opened) => passkeysOf(tag, found.msk, opened),
      }
    },
    /** The remembered account a phone key opens, which then signs with its passkey. */
    async findByPhoneKey(ask: PhoneKeySignIn): Promise<FoundAccount> {
      const tuple = await chain.oxideTuple.read()
      const held = await heldAccounts()
      const found = await phoneKeySignIn(await signInChain(tuple, held), ask)
      return {
        stale: await holdsOtherAccount(held, found, deriveAddress),
        ...(found.tag && { tag: found.tag }),
        name: found.name,
        open: (tag) => open(tuple, found, tag, ask.credentialId),
        passkeys: (tag, opened) => passkeysOf(tag, found.msk, opened),
      }
    },
    /** A @tag for a new account, and the grant its claim spends. */
    drawTag: () => drawTag(ctx.page),
    checkTag: async (tag: string) => (await probeNameAvailability(ctx.page, tag)).status,
    /** The phone key slot of the account a sign-up's passkey makes, named by its master key. */
    phoneKeySlot: (creation: PasskeyCreation) =>
      phoneKeySlot(deriveMskFromPrfOutput(creation.prfOutput)),
    /** Seals the master key a sign-up's passkey derives to its second key. */
    sealSecondKey: (creation: PasskeyCreation, second: BackupKeyCreation, signal: AbortSignal) =>
      sealSecondKey(ctx.page, deriveMskFromPrfOutput(creation.prfOutput), second, signal),
    /**
     * The new account a sign-up's passkey makes: its PRF derives the master key, and it holds that
     * passkey, then `second` when the sign-up added one.
     */
    async created(
      creation: PasskeyCreation,
      second?: SecondKey,
    ): Promise<Omit<FoundAccount, "passkeys">> {
      ctx.signUps.keep(creation)
      const tuple = await chain.oxideTuple.read()
      const msk = deriveMskFromPrfOutput(creation.prfOutput)
      const pubkeyHex = Buffer.from(creation.created.pubkey).toString("hex")
      const passkeys = second ? [pubkeyHex, second.pubkeyHex] : [pubkeyHex]
      const address = await deriveAddress(msk, passkeys)
      return {
        stale: await holdsOtherAccount(
          await heldAccounts(),
          { msk, address, passkeys },
          deriveAddress,
        ),
        name: () => undefined,
        open: async (tag) => {
          // L1 lists none of its keys until its @tag registers, so a sign-in reads them here.
          if (second)
            await ctx.page.database.write(async (w) =>
              w.put(savedKeySetKey(address), JSON.stringify(passkeys)),
            )
          return open(
            tuple,
            { msk, pubkeyHex, passkeys, passkey: passkeyFacts(creation) },
            tag,
            creation.created.credentialId,
            second,
          )
        },
      }
    },
    /** The account a sign-in kept: its key derives it again, and it opens without the chain. */
    async reopen(kept: KeptAccount): Promise<FoundAccount> {
      const tuple = await chain.oxideTuple.read()
      const msk = Fr.fromHexString(kept.msk)
      const derived = await deriveAddress(msk, kept.passkeys)
      if (!kept.passkeys.includes(kept.pubkeyHex) || !same(derived, kept.address))
        throw new WalletError("account.unlockFailed", "the kept key derives another account")
      const { passkeys, tag, credentialId } = kept
      return {
        stale: await holdsOtherAccount(
          await heldAccounts(),
          { msk, address: derived, passkeys },
          deriveAddress,
        ),
        tag,
        name: () => undefined,
        open: (named) => open(tuple, { ...kept, msk }, named, credentialId),
        passkeys: (named, opened) => passkeysOf(named, msk, opened),
      }
    },
  }
}
