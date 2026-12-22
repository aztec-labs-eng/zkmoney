import SCENARIO_HELP from "./demoScenarios.json"
import { PaylinkActionEnum, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EcdsaK256AlphaAuthProvider } from "@obsidion/sdk"
import {
  WalletError,
  fundingOf,
  readIdentity,
  recordOf,
  type PaylinkTransaction,
  type SipaDeposit,
  type TokenTransaction,
  type Transaction,
  type WithdrawalRecord,
  type Session,
} from "@obsidion/front-core"
import type { Pace } from "@obsidion/core/cadence"
import type { WebBootConfig } from "../config/env"
import { saveIdentity } from "../session/account"
import { WebPasskeyIdentityMap } from "../platform/auth/WebPasskeyIdentityMap"
import { activateTab } from "../platform/storage/activeTab"
import { writeDeviceKeys } from "../platform/storage/deviceKeys"
import { WEB_STORAGE_PREFIX } from "../platform/storage/WebStorageAdapter"
import { walletStorage } from "../platform/storage/walletStorage"
import { openPage, type Page, type PageScreens } from "../app/sessionDeps"
import { devMockRoute } from "../app/devRoutes"
import {
  STAGE_NOTHING,
  type PrimedReads,
  type ReadonlyStore,
  type TeeSignerSource,
} from "@obsidion/front-core"
import { activeNamespace, commitSecret, sessionLoaded, signedInAccount } from "../session/session"
import { DEMO_DEFAULT_SCENARIO, DEMO_SCENARIOS, type DemoMode, type DemoScenario } from "./demoFlag"
import { acrossBridge } from "@obsidion/wallet-features/flows/walletChains"
import { shortAddr, usdAtomic } from "../ui/parts/format"
import {
  activityDeposits,
  demoBridgeIns,
  demoClaimFragments,
  demoContacts,
  demoPayDetails,
  demoRequests,
  demoTransactions,
  demoWithdrawals,
  recoveryDeposits,
  DEMO_BALANCE_RAW,
  DEMO_COMPLETE_ADDRESS,
  DEMO_CREDENTIAL_ID,
  DEMO_HANDLE,
  DEMO_L2_ADDRESS,
  DEMO_L2_TOKEN,
  DEMO_MSK_HEX,
  DEMO_NETWORK_ID,
  DEMO_OXIDE_DEPLOYMENT,
  DEMO_OXIDE_TUPLE,
  DEMO_PASSKEY_PUBKEY_HEX,
  DEMO_SIGNING_KEY_HEX,
} from "./demoFixtures"
import { demoContactResolution, longDemoContacts } from "./contactDemo"
import { installFakeEthereum } from "./fakeEthereum"
import { fakeL1Wallet } from "./fakeL1Wallet"
import {
  createL1RpcHandler,
  installL1RpcStub,
  registerDemoSipaPrediction,
  type SipaPredictions,
} from "./fakeL1Rpc"
import { DEMO_PAST_USER, mockOnboarding as onboardingMock } from "./mockOnboarding"
import { demoDepositAddress } from "./demoDeposit"
import { demoBridgeIn } from "./fakeBridgeIn"
import { mockQuoteBridgeOut, withdrawMock } from "./mockWithdraw/mockWithdraw"
import { depositMock } from "./mockDeposit"
import { payMock } from "./mockPay"
import { homeMock } from "./mockHome"
import type { DemoMock } from "./demoMock"
import type { WebWalletConfig } from "../config/env"
import type { Analytics } from "../lib/analytics"
import type { DialogLayers } from "../app/dialogLayers"
import type { ErrorModal } from "../errors/errorModal"
import { liveStore, type ChainClock, type ChainTime } from "@obsidion/front-core"

function demoChainClock(page: () => Pick<Page, "now">): ChainClock {
  return liveStore<ChainTime | undefined>(undefined, {
    whileSubscribed(set) {
      set({ seconds: Math.floor(page().now() / 1000), lead: 0 })
      return () => {}
    },
  })
}

async function resetWalletStorage(): Promise<void> {
  // eslint-disable-next-line local/legacy-store -- ZKM-1625
  await walletStorage.commitRemoveUnder(WEB_STORAGE_PREFIX)
  await walletStorage.commitRemoveUnder("webwallet.")
}

async function seedIdentity(page: Page, rpId: string): Promise<Session> {
  const unlocked = {
    secretKey: Fr.fromHexString(DEMO_MSK_HEX),
    authProvider: new EcdsaK256AlphaAuthProvider(Buffer.from(DEMO_SIGNING_KEY_HEX, "hex")),
  }
  const scope = { auth: page.auth, device: page.device, page }
  const committed = await commitSecret(scope, unlocked, () => true)
  if (!committed) throw new WalletError("wallet.notReady", "the demo commit did not land")
  await new WebPasskeyIdentityMap(page.database, rpId, page.now).upsert({
    credentialId: DEMO_CREDENTIAL_ID,
    l2Address: DEMO_L2_ADDRESS,
    pubkey: DEMO_PASSKEY_PUBKEY_HEX,
    isMskRoot: true,
  })
  await signedInAccount(committed.session).apply({
    type: "saved",
    completeAddress: DEMO_COMPLETE_ADDRESS,
    signer: { credentialId: DEMO_CREDENTIAL_ID, pubkey: DEMO_PASSKEY_PUBKEY_HEX },
  })
  await saveIdentity(
    page,
    { handle: DEMO_HANDLE, address: DEMO_L2_ADDRESS, claimedAt: page.now() },
    STAGE_NOTHING,
  )
  return committed.session
}

async function seedBalance(session: Session, networkType: string, balance: bigint): Promise<void> {
  void session.balances
  const { balanceStore } = session
  if (!balanceStore) throw new WalletError("wallet.notReady", "the demo seeds an account session")
  const scope = `${networkType}:${DEMO_COMPLETE_ADDRESS}`
  await balanceStore.write(scope, DEMO_L2_TOKEN, balance, undefined, undefined, WALLET_TOKEN_SYMBOL)
}

async function seedDeposits(
  session: Session,
  records: SipaDeposit[],
  predictions: SipaPredictions,
): Promise<void> {
  const store = session.sipaDeposits
  for (const record of records) {
    await store.adopt({ ...record, networkId: DEMO_NETWORK_ID })
    registerDemoSipaPrediction(predictions, record.recipientHash, record.sipaAddress)
  }
}

async function seedWithdrawals(session: Session, records: WithdrawalRecord[]): Promise<void> {
  const store = session.withdrawals
  for (const record of records) await store.create({ ...record, networkId: DEMO_NETWORK_ID })
}

async function seedBridgeIns(session: Session, now: number): Promise<void> {
  const bridgeChains = acrossBridge(session.page.config)?.chains ?? []
  const chains = bridgeChains.map((c) => c.chainId)
  if (!chains.length) return
  for (const chain of bridgeChains)
    installL1RpcStub(chain.rpcUrl, createL1RpcHandler(chain.chainId, session.page.now))
  const { bridgeIns } = session
  for (const record of demoBridgeIns(now, chains)) await bridgeIns.rebuild(record)
}

async function seedTransactions(session: Session, rows: Transaction[]): Promise<void> {
  const { transfers, paylinks, operations } = session
  for (const tx of rows) {
    const row = { ...tx, networkId: DEMO_NETWORK_ID }
    const link = row as PaylinkTransaction
    if (link.emailPaymentAction === PaylinkActionEnum.PAY && link.payToEmailSecret) {
      await paylinks.put(recordOf({ ...link, payToEmailSecret: link.payToEmailSecret }))
      await transfers.record(fundingOf(row))
    } else if (row.status === "pending" && row.action === "send") {
      const { token, to = "", toTag } = row as TokenTransaction
      const operationId = row.operationId ?? `demo-${row.txHash}`
      const payload = { networkId: DEMO_NETWORK_ID, token, amountAtomic: String(row.amountAtomic) }
      const summary = `${usdAtomic(row.amountAtomic)} to ${toTag ? `@${toTag}` : shortAddr(to)}`
      await operations.begin({ operationId, flow: "send", summary }, row.timestamp)
      await operations.apply(operationId, {
        type: "transfer",
        transfer: { kind: "send", payload: { ...payload, to, toTag } },
      })
      if (row.txHash) await operations.apply(operationId, { type: "sent", txHash: row.txHash })
      operations.release(operationId)
    } else await transfers.record(row)
  }
}

async function seedContactsAndRequests(
  session: Session,
  now: number,
  networkId: string,
  longContacts = false,
): Promise<void> {
  const { contacts, requests, payDetails } = session
  if (!contacts || !payDetails)
    throw new WalletError("wallet.notReady", "the demo seeds an account session")
  await contacts.addEntries(longContacts ? longDemoContacts() : demoContacts())
  await payDetails.apply({ type: "found", ...demoPayDetails() })
  for (const request of demoRequests(now, networkId)) await requests.add(request)
}

async function foreignWalletState(page: Page, rpId: string): Promise<string | null> {
  await page.device.load()
  const identity = await readIdentity(page.database.scoped(activeNamespace(page.device).prefix))
  if (identity && identity.address !== DEMO_L2_ADDRESS) {
    return `a wallet identity ("${identity.handle}")`
  }
  const opening = await new WebPasskeyIdentityMap(page.database, rpId, page.now).getOpeningRecord()
  if (opening && opening.l2Address !== DEMO_L2_ADDRESS) return "a passkey for another account"
  return null
}

function demoHelp(): string {
  const rows: [string, string][] = [
    ...DEMO_SCENARIOS.map((name): [string, string] => [
      `?demo=${name}`,
      SCENARIO_HELP[name] ?? "(no description)",
    ]),
    ["?demo", `same as ?demo=${DEMO_DEFAULT_SCENARIO}`],
    ["?demo=off", "leave demo mode (clears the sessionStorage latch)"],
  ]
  const width = Math.max(...rows.map(([query]) => query.length))
  const lines = rows.map(([query, what]) => `  ${query.padEnd(width)}  ${what}`)
  return [
    "[demo] URL queries:",
    ...lines,
    "  The scenario is latched in sessionStorage, so in-app navigation keeps it.",
  ].join("\n")
}

function urlMock(config: WebWalletConfig, page: () => Page): DemoMock | undefined {
  const route = devMockRoute(window.location.pathname, window.location.search)
  if (!route) return undefined
  const { area, name, query } = route
  const now = () => page().now()
  if (area === "deposit") return depositMock(name, query, config, now)
  if (area === "withdraw") return withdrawMock(name, config, page)
  if (area === "home") return homeMock(name, config)
  return payMock(name, query, config, now)
}

const demoTeeSigner: TeeSignerSource = {
  label: "demo",
  load: (signal) =>
    new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
}

export async function seedDemo(
  scenario: DemoScenario,
  boot: WebBootConfig,
  demo: DemoMode,
  errors: ErrorModal,
  {
    primed = { tuple: DEMO_OXIDE_TUPLE, deployment: DEMO_OXIDE_DEPLOYMENT },
    pace,
    visible,
    analytics,
    dialogs,
    now: testNow,
  }: {
    primed?: PrimedReads
    pace?: Pace
    visible?: ReadonlyStore<boolean>
    analytics?: Analytics
    dialogs?: DialogLayers
    now?: () => number
  } = {},
): Promise<Page | null> {
  const { config } = boot
  const mock = urlMock(config, () => page)
  const screens: PageScreens = {}
  const page = openPage(boot, {
    onboardingMock,
    demoDepositAddress: mock?.demoDepositAddress ?? demoDepositAddress,
    primed,
    pace,
    visible,
    demo,
    analytics,
    dialogs,
    errors,
    now: testNow,
    chainClock: demoChainClock(() => page),
    ...(mock && { screens }),
    teeSignerSource: demoTeeSigner,
    bridgeInProvider: mock?.bridgeInProvider ?? demoBridgeIn(() => page.now()),
    loaders: {
      bridgeOutQuote: (_facts, ask) => mockQuoteBridgeOut(ask, page),
      resolveTag: (tag, { fresh }) => demoContactResolution(demo, tag, fresh, page),
      slotGrid: async () => ({ l1GenesisTime: 0, slotDuration: 1 }),
      ...mock?.loaders,
    },
    l1Wallet: (deps) =>
      fakeL1Wallet(deps, {
        chainId: config.l1ChainId,
        connected: mock?.connected,
        provider: () => window.ethereum,
        clock: () => page,
      }),
  })
  const foreign = await foreignWalletState(page, config.rpId)
  if (foreign) {
    console.error(
      `[demo] refusing to seed: this origin already holds ${foreign}. ` +
        "Demo mode replaces the origin's wallet state — use a browser profile without a wallet. " +
        "Booting the real app.",
    )
    demo.disable()
    return null
  }

  activateTab(page.tabState)
  const now = page.now()
  console.info(`[demo] seeding scenario "${scenario}" — this origin's wallet state is replaced`)
  console.info(demoHelp())

  await resetWalletStorage()
  await page.device.load()
  await writeDeviceKeys(page.database, { hideBalances: "false" })
  const opened = page.switchTo(activeNamespace(page.device))
  await sessionLoaded(opened)
  if (scenario === "onboarding") {
    installL1RpcStub(config.l1RpcUrl, createL1RpcHandler(config.l1ChainId, page.now))
    const query = new URLSearchParams(location.search)
    const name = query.get("mock")
    if (name?.startsWith("draft")) opened.signup.setDrawnOffer(query.get("handle") ?? "demo")
    page.pastUser.setVerified(name === "draft-verified" ? DEMO_PAST_USER : undefined)
    return page
  }
  const predictions: SipaPredictions = new Map()
  installL1RpcStub(config.l1RpcUrl, installFakeEthereum(config.l1ChainId, page.now, predictions))

  const session = await seedIdentity(page, config.rpId)
  await seedBalance(session, config.network, scenario === "empty" ? 0n : DEMO_BALANCE_RAW)

  if (scenario === "recovery") {
    await seedDeposits(session, recoveryDeposits(now), predictions)
    await seedTransactions(session, demoTransactions(now).slice(0, 2))
  }
  if (["activity", "contacts", "contact-search", "share-retry", "share-long"].includes(scenario)) {
    await seedContactsAndRequests(
      session,
      now,
      config.network,
      scenario === "contacts" || scenario === "contact-search",
    )
    await seedTransactions(session, demoTransactions(now))
    await seedWithdrawals(session, demoWithdrawals(now))
    await seedDeposits(session, activityDeposits(now), predictions)
    await seedBridgeIns(session, now)
    const claims = demoClaimFragments()
    console.info(
      `[demo] claimable paylinks:\n  direct: /link#${claims.direct}\n  email:  /link#${claims.email}`,
    )
  }
  if (mock) {
    if (mock.balance !== undefined) await seedBalance(session, config.network, mock.balance)
    Object.assign(screens, await mock.seed(session, predictions))
  }
  return page
}
