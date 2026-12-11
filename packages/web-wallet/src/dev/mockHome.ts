/**
 * Dev `/dev/mock/home/<name>`: Home over a pending registration for the demo account, waiting for
 * its activation deposit or in one of the states whose banner holds a loader. The records are saved as they are, past the Transition,
 * as a fixture's state; the page's fakes keep the rest off the network.
 */
import { parseUnits, type Address, type Hex } from "viem"
import {
  encodeRecord,
  registrationId,
  type PendingRegistrationRecord,
  type RegistrationTerms,
} from "@obsidion/front-core"
import type { WebWalletConfig } from "../config/env"
import type { Session } from "@obsidion/front-core"
import type { HomeMockName } from "../app/devRoutes"
import { DEMO_L1_TOKEN, registerDemoSipaPrediction } from "./fakeL1Rpc"
import { writeDeviceKeys } from "../platform/storage/deviceKeys"
import { DEMO_CREDENTIAL_ID, DEMO_HANDLE, DEMO_L2_ADDRESS, DEMO_NETWORK_ID } from "./demoFixtures"
import type { DemoMock } from "./demoMock"

const ACCOUNT = "0x00000000000000000000000000000000000a11ce" as Address
const SIPA = "0x000000000000000000000000000000000005a1a0" as Address
const NAME_HASH: Hex = `0x${"7a".repeat(32)}`
const DAI = (n: string) => parseUnits(n, 18).toString()

interface MockDef {
  record: Partial<PendingRegistrationRecord>
  /** The deposit the address shows, in DAI. */
  deposit?: string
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

export const HOME_MOCKS: Record<HomeMockName, (now: number) => MockDef> = {
  "deposit-owed": () => ({ record: { route: "random", tagConfirmed: true } }),
  "ticket-sent": (now) => ({
    record: { route: "ticket", terms: ticketTerms(now), fundedAt: now },
  }),
  "deposit-detected": () => ({ record: { route: "random", tagConfirmed: true }, deposit: "5" }),
  "claiming": (now) => ({ record: { route: "random", tagConfirmed: true, fundedAt: now } }),
}

/** The mock named `name`; undefined for no such mock. */
export function homeMock(name: string, config: WebWalletConfig): DemoMock | undefined {
  const def = HOME_MOCKS[name as HomeMockName]
  if (!def) return undefined
  return {
    loaders: {},
    connected: false,
    async seed(session: Session, predictions) {
      const now = session.page.now()
      const { record: over, deposit } = def(now)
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
          amountAtomic: DAI(deposit),
          heldBalance: DAI(deposit),
          phase: "funded",
          startTime: now,
          intent: "registration",
        })
      }
      return {}
    },
  }
}
