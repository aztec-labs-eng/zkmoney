import { seedDemo as actual } from "../../../src/dev/seedDemo"
import { DEMO_OXIDE_DEPLOYMENT, DEMO_OXIDE_TUPLE } from "../../../src/dev/demoFixtures"
import { installFakeEthereum } from "../../../src/dev/fakeEthereum"
import { installL1RpcStub } from "../../../src/dev/fakeL1Rpc"
import { captureDemo, captureOn, captureSession, fixtureState } from "./control"
import { seedRegistration } from "./registration-seed"
import { seedProcessing } from "./processing-seed"
import { entryPath, TOKEN, SIPA } from "./data"
import { desktopState, installDesktopBridge, seedPublishedAddress } from "./desktop"
import { parseUnits } from "viem"
import { STAGE_NOTHING, WalletError } from "@obsidion/front-core"
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import {
  DEMO_COMPLETE_ADDRESS,
  DEMO_CREDENTIAL_ID,
  DEMO_L2_ADDRESS,
  DEMO_L2_TOKEN,
  demoRequests,
} from "../../../src/dev/demoFixtures"
import { saveIdentity } from "../../../src/session/account"
import { WebPasskeyIdentityMap } from "../../../src/platform/auth/WebPasskeyIdentityMap"
import { writeDeviceKeys } from "../../../src/platform/storage/deviceKeys"
import { backupFixture, keyPubkey, sessionPubkeyHex } from "./backup-passkey"
import { credentialFixture } from "./credential-read"
import { VERIFIED_PROFILE, verifiedDeployment, verifiedTuple } from "./verified-route"
import { seedVerifiedAddress, verifiedFixture } from "./verified-seed"
import {
  answerSavingsReads,
  savingsDeployment,
  savingsFixture,
  savingsListed,
  savingsWords,
  seedSavings,
} from "./savings-seed"
export * from "../../../src/dev/seedDemo"
export const seedDemo: typeof actual = async (scenario, boot, demo, errors, { pace } = {}) => {
  // The swap stack's contracts, so the withdrawal offers its swapped coins and gas step.
  const baseTuple = {
    ...DEMO_OXIDE_TUPLE,
    l2Token: TOKEN,
    swapEscrowFactoryV2: SIPA,
    operationExecutor: "0x0e5e000000000000000000000000000000000e5e",
    accountFactory: "0xacc0000000000000000000000000000000000fac",
    l2Broadcaster: `0x${"b0".repeat(32)}`,
  }
  const savings = savingsFixture()
  // A credential fixture binds the verified route, so the entries to the verify sheet show.
  const verified = credentialFixture() !== null
  const tuple = verified ? verifiedTuple(baseTuple) : baseTuple
  const deployment = savings
    ? savingsDeployment(savings)
    : verified
    ? verifiedDeployment(DEMO_OXIDE_TUPLE)
    : DEMO_OXIDE_DEPLOYMENT
  // A savings fixture's profile lists its holdings and names them; a credential fixture's turns
  // on verified deposits.
  const opened =
    savings || verified
      ? {
          ...boot,
          config: {
            ...boot.config,
            ...(savings && {
              holdings: savingsListed(savings),
              holdingCopy: savingsWords(savings),
            }),
            ...(verified && {
              features: { ...boot.config.features, verifiedDeposits: VERIFIED_PROFILE },
            }),
          },
        }
      : boot
  const seeded = await actual(scenario, opened, demo, errors, {
    primed: fixtureState() ? { tuple, deployment } : undefined,
    pace,
  })
  if (seeded) captureOn(seeded)
  else captureDemo.disable()
  if (!seeded || !demo.active() || !fixtureState()) return seeded
  const session = captureSession()
  const { config } = boot
  if (scenario === "onboarding")
    installL1RpcStub(config.l1RpcUrl, installFakeEthereum(config.l1ChainId, seeded.now))
  const query = new URLSearchParams(location.search)
  const registration = query.get("registrationFixture")
  if (registration) await seedRegistration(session, registration)
  // `?identityFixture=pending`: the seeded tag is still registering, as after a signup.
  const identity = query.get("identityFixture")
  if (identity) {
    if (identity !== "pending") throw new Error(`Unknown identity fixture: ${identity}`)
    const current = session.identity.get().value
    if (current) await saveIdentity(seeded, { ...current, pending: true }, STAGE_NOTHING)
  }
  const processing = query.get("processingFixture")
  if (processing) await seedProcessing(session, processing)
  // `?verifiedFixture=<step>`: the account's verified address, at that step of its authorization.
  const verifiedStep = verifiedFixture()
  if (verifiedStep) await seedVerifiedAddress(session, verifiedStep)
  // `?balanceFixture=<tokens>` replaces the seeded wallet balance.
  const balance = query.get("balanceFixture")
  if (balance) {
    if (!/^\d+(\.\d+)?$/.test(balance)) throw new Error(`Unknown balance fixture: ${balance}`)
    const { balanceStore } = session
    if (!balanceStore)
      throw new WalletError("wallet.notReady", "the balance fixture seeds an account session")
    const scope = `${config.network}:${DEMO_COMPLETE_ADDRESS}`
    const atomic = parseUnits(balance, 18)
    await balanceStore.write(
      scope,
      DEMO_L2_TOKEN,
      atomic,
      undefined,
      undefined,
      WALLET_TOKEN_SYMBOL,
    )
  }
  // No sync or deposit replay runs here, so both count as over: the sponsored rail is read after
  // them.
  if (verified) {
    session.milestones.mark("firstBalance")
    session.milestones.mark("depositsReplayed")
  }
  // `?requestsFixture=sent`: only the demo's own requests, so Requests' Received side is empty.
  if (query.get("requestsFixture") === "sent") {
    for (const request of demoRequests(Date.now(), config.network))
      if (request.direction === "outgoing") await session.requests.add(request)
  }
  // A visitor holds no Savings: its landing reads the fixture's vaults alone.
  if (savings && !session.balanceStore) answerSavingsReads(config.l1RpcUrl, savings)
  else if (savings) await seedSavings(session, savings)
  // `?backupFixture=<name>`: the session signs with the demo passkey, whose record Settings reads the
  // protection level from, and the fixture's keys carry their names and managers on this device.
  const backup = backupFixture()
  if (backup) {
    const records = new WebPasskeyIdentityMap(seeded.database, config.rpId, seeded.now)
    await writeDeviceKeys(seeded.database, { credentialId: DEMO_CREDENTIAL_ID })
    if (backup.oneDevice) await records.setBackupEligible(DEMO_CREDENTIAL_ID, false)
    if (typeof backup.keys === "object") {
      const own = await sessionPubkeyHex()
      const names = Object.fromEntries(
        backup.keys.flatMap((key) => (key.name ? [[keyPubkey(key, own), key.name]] : [])),
      )
      await writeDeviceKeys(seeded.database, { passkeyNames: JSON.stringify(names) })
      // A record per key this browser saw created, which the key list reads the manager from.
      for (const key of backup.keys) {
        if (!key.aaguid && !key.securityKey) continue
        await records.upsert({
          credentialId: key.session ? DEMO_CREDENTIAL_ID : `capture-${key.role}`,
          l2Address: DEMO_L2_ADDRESS,
          pubkey: keyPubkey(key, own),
          isMskRoot: key.role === "sign-up",
          ...(key.aaguid && { prfAaguid: key.aaguid }),
          ...(key.securityKey && { securityKey: true }),
        })
      }
    }
  }
  if (desktopState()) {
    installDesktopBridge()
    await seedPublishedAddress(session, SIPA)
  }
  const entry = query.get("flowEntry")
  if (entry) {
    const destination = new URL(
      entryPath(entry, session.page.config.profileRollupVersion),
      location.origin,
    )
    query.delete("flowEntry")
    destination.search = query.toString()
    history.replaceState(history.state, "", destination)
  }
  return seeded
}
