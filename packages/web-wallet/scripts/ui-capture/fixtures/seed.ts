import { seedDemo as actual } from "../../../src/dev/seedDemo"
import { getConfig } from "../../../src/config/env"
import { primeOxideTuple } from "../../../src/config/oxideTuple"
import { DEMO_OXIDE_TUPLE } from "../../../src/dev/demoFixtures"
import { isDemoMode } from "../../../src/dev/demoFlag"
import { installFakeEthereum } from "../../../src/dev/fakeEthereum"
import { installL1RpcStub } from "../../../src/dev/fakeL1Rpc"
import { captureOn, captureSession, fixtureState } from "./control"
import { seedRegistration } from "./registration-seed"
import { seedProcessing } from "./processing-seed"
import { entryPath, TOKEN, SIPA } from "./data"
import { desktopState, installDesktopBridge, seedPublishedAddress } from "./desktop"
import { etherfiFixture } from "./etherfi-check"
import { savingsFixture, seedSavings } from "./savings-fixture"
import { parseUnits } from "viem"
import { WalletError } from "@obsidion/front-core"
import { DEMO_COMPLETE_ADDRESS, DEMO_L2_TOKEN } from "../../../src/dev/demoFixtures"
import { saveIdentity } from "../../../src/session/account"
export * from "../../../src/dev/seedDemo"
export const seedDemo: typeof actual = async (scenario) => {
  const seeded = await actual(scenario)
  if (seeded) captureOn(seeded)
  if (seeded && isDemoMode() && savingsFixture()) await seedSavings(captureSession(seeded))
  // `?etherfiFixture=confirmed|rejected` also enters this block so the tuple prime below runs
  // without a `flowFixture`.
  const etherfi = seeded && isDemoMode() && etherfiFixture()
  if (!seeded || !isDemoMode() || (!fixtureState() && !etherfi)) return seeded
  const session = captureSession()
  const config = getConfig()
  if (scenario === "onboarding") installL1RpcStub(config.l1RpcUrl, installFakeEthereum(config.l1ChainId))
  primeOxideTuple(getConfig(), {
    ...DEMO_OXIDE_TUPLE,
    l2Token: TOKEN,
    swapEscrowFactoryV2: SIPA,
    // The fields a fresh-address withdrawal quotes and burns through; the demo tuple is thin.
    accountFactory: "0xac7000000000000000000000000000000000fa07",
    l2Broadcaster: "0xb10a0000000000000000000000000000000dc457",
    operationExecutor: "0x09e5a000000000000000000000000000000ec01e",
  })
  const query = new URLSearchParams(location.search)
  const registration = query.get("registrationFixture")
  if (registration) await seedRegistration(session, registration)
  // `?identityFixture=pending`: the seeded tag is still registering, as after a signup.
  const identity = query.get("identityFixture")
  if (identity) {
    if (identity !== "pending") throw new Error(`Unknown identity fixture: ${identity}`)
    const current = session.identity.get().value
    if (current) await saveIdentity(seeded, { ...current, pending: true })
  }
  const processing = query.get("processingFixture")
  if (processing) await seedProcessing(session, processing)
  // `?balanceFixture=<tokens>` replaces the seeded wallet balance.
  const balance = query.get("balanceFixture")
  if (balance) {
    if (!/^\d+(\.\d+)?$/.test(balance)) throw new Error(`Unknown balance fixture: ${balance}`)
    const { balanceStore } = session
    if (!balanceStore) throw new WalletError("wallet.notReady", "the balance fixture seeds an account session")
    await balanceStore.write(`${config.network}:${DEMO_COMPLETE_ADDRESS}`, DEMO_L2_TOKEN, parseUnits(balance, 18))
  }
  if (desktopState()) {
    installDesktopBridge()
    await seedPublishedAddress(session, SIPA)
  }
  const entry = query.get("flowEntry")
  if (entry) {
    const destination = new URL(entryPath(entry), location.origin)
    query.delete("flowEntry")
    destination.search = query.toString()
    history.replaceState(history.state, "", destination)
  }
  return seeded
}
