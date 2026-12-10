/**
 * Dev `/dev/mock/home/<name>`: Home over a pending registration for the demo account, in one of
 * the states whose banner holds a loader, or owed with a wallet connected that bridges in. The
 * records are saved as they are, past the Transition, as a fixture's state; the page's fakes keep
 * the rest off the network.
 */
import { parseUnits, type Address, type Hex } from "viem"
import {
  encodeRecord,
  registrationId,
  type BridgeInRecord,
  type PendingRegistrationRecord,
  type RegistrationTerms,
} from "@obsidion/front-core"
import { bridgeLanding } from "@obsidion/wallet-features/flows/deposit/bridgeChains"
import { acrossBridge } from "@obsidion/wallet-features/flows/walletChains"
import type { WebWalletConfig } from "../config/env"
import type { Session } from "@obsidion/front-core"
import type { HomeMockName } from "../app/devRoutes"
import { DEMO_L1_TOKEN, registerDemoSipaPrediction } from "./fakeL1Rpc"
import { writeDeviceKeys } from "../platform/storage/deviceKeys"
import { DEMO_CREDENTIAL_ID, DEMO_HANDLE, DEMO_L2_ADDRESS, DEMO_NETWORK_ID } from "./demoFixtures"
import type { DemoMock } from "./demoMock"
import { mockBridgeIn, mockBridgeRecord, originLoaders } from "./mockDeposit"
import { loadDepositTokens } from "@obsidion/front-core"

const ACCOUNT = "0x00000000000000000000000000000000000a11ce" as Address
const SIPA = "0x000000000000000000000000000000000005a1a0" as Address
const NAME_HASH: Hex = `0x${"7a".repeat(32)}`
const DAI = (n: string) => parseUnits(n, 18).toString()

interface MockDef {
  record: Partial<PendingRegistrationRecord>
  /** The deposit the address shows, in DAI. */
  deposit?: string
  /** A wallet is connected, and the profile's bridge carries in from its chains. */
  connected?: boolean
  /** A bridge-in from that wallet to the address, at this status. */
  bridgeIn?: BridgeInRecord["status"]
}

/** Terms a paylink's golden ticket bought, live for a day. */
const ticketTerms = (now: number): RegistrationTerms => ({
  deadline: Math.floor(now / 1000) + 86_400,
  fee: DAI("0.5"),
  minDeposit: "0",
  feeWaived: true,
  paylinkFunded: true,
  paylinkId: "id:demo-link",
})

/** A paid tag's terms, live for a day: a 10 DAI ask, 5 of it the tag's price. */
const paidTerms = (now: number): RegistrationTerms => ({
  deadline: Math.floor(now / 1000) + 86_400,
  fee: DAI("5"),
  minDeposit: DAI("5"),
})

const owed = (now: number): MockDef => ({
  record: { route: "paid", tagConfirmed: true, fee: DAI("5"), terms: paidTerms(now) },
  connected: true,
})

export const HOME_MOCKS: Record<HomeMockName, (now: number) => MockDef> = {
  "ticket-sent": (now) => ({
    record: { route: "ticket", terms: ticketTerms(now), fundedAt: now },
  }),
  "deposit-detected": () => ({ record: { route: "random", tagConfirmed: true }, deposit: "5" }),
  "claiming": (now) => ({ record: { route: "random", tagConfirmed: true, fundedAt: now } }),
  "registration-owed": owed,
  "registration-bridging": (now) => ({ ...owed(now), bridgeIn: "pending" }),
}

/** The mock named `name`; undefined for no such mock. */
export function homeMock(
  name: string,
  config: WebWalletConfig,
  now: () => number,
): DemoMock | undefined {
  const def = HOME_MOCKS[name as HomeMockName]
  if (!def) return undefined
  const connected = !!def(0).connected
  return {
    loaders: connected ? originLoaders(config) : {},
    connected,
    ...(connected && { bridgeInProvider: mockBridgeIn(config, now) }),
    async seed(session: Session, predictions) {
      const now = session.page.now()
      const { record: over, deposit, bridgeIn } = def(now)
      const record: PendingRegistrationRecord = {
        account: ACCOUNT,
        tag: DEMO_HANDLE,
        nameHash: NAME_HASH,
        l2Address: DEMO_L2_ADDRESS as Hex,
        l1ChainId: config.l1ChainId,
        sipaAddress: SIPA,
        fee: DAI("0.5"),
        beneficiary: ACCOUNT,
        depositToken: DEMO_L1_TOKEN,
        broadcast: true,
        phase: "awaiting_deposit",
        retries: 0,
        startTime: now,
        ...over,
      }
      // The demo account signs in without its passkey: naming it shows the account's passkeys.
      await writeDeviceKeys(session.page.database, { credentialId: DEMO_CREDENTIAL_ID })
      await session.page.device.load()
      await session.registrations.ready
      await session.db.write(async (w) =>
        w.put(`acct/registrations/${registrationId(SIPA)}`, encodeRecord(record)),
      )
      if (deposit) {
        registerDemoSipaPrediction(predictions, NAME_HASH, SIPA)
        await session.sipaDeposits.adopt({
          sipaAddress: SIPA,
          networkId: DEMO_NETWORK_ID,
          recipientL2Address: DEMO_L2_ADDRESS,
          messageSecret: NAME_HASH,
          recipientHash: NAME_HASH,
          recoveryAddress: ACCOUNT,
          l1ChainId: config.l1ChainId,
          tokenAddress: DEMO_L1_TOKEN,
          tokenSymbol: "DAI",
          amount: deposit,
          heldBalance: DAI(deposit),
          phase: "funded",
          startTime: now,
          intent: "registration",
        })
      }
      const chain = acrossBridge(config)?.chains[0]
      const landing = bridgeLanding(
        (await loadDepositTokens(session.page, "registration")).offered,
        "USDC",
      )
      if (bridgeIn && chain && landing)
        await session.bridgeIns.rebuild({
          ...mockBridgeRecord(chain.chainId, "USDC", landing, bridgeIn, now, {
            input: "10.01",
            output: "10",
            fee: "0.01",
          }),
          recipient: SIPA,
        })
      return {}
    },
  }
}
