// @vitest-environment node
/**
 * A fresh-browser sign-in into an account whose registration broadcast landed but never settled: the
 * account record that broadcast wrote names the tag, the fee and the salt, so the sign-in picks the
 * registration up at the address that broadcast published, with either passkey, and files that
 * broadcast as landed.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { Address, Hex, PublicClient } from "viem"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { AccountRecord, PasskeyFacts } from "@obsidion/sdk"
import {
  LEDGER_NANO_X_AAGUID,
  ONEPASSWORD_AAGUID,
  registrationFloor,
  ZERO_AAGUID,
  WITHDRAWAL_FEES,
} from "@obsidion/core/constants"
import copy from "@obsidion/wallet-features/onboarding/steps/SignupBackup/SignupBackup.copy"
import { selectAccountPasskeys } from "../../../src/app/signupBackup"
import { signupPasskeyRow } from "../../../src/ui/onboarding/steps/SignupBackup/signupPasskeyRow"
import { backupRecordFor } from "../../../src/platform/auth/WebPasskeyIdentityMap"
import { FakePasskeyCeremony } from "../../support/fakePasskeyCeremony"
import {
  accountOf,
  gateFor,
  h,
  masterKeyOnly,
  page,
  serviceOver,
  signInDeps,
  signInHooks,
} from "../../support/freshBrowserSignIn"
import { recoveryLogsHolding } from "../../support/recoveryLogs"
import { EXECUTOR } from "../../support/executor"
import { assignReads, fakeReads } from "../../support/fakeReads"
import { l1Reads, relaySponsor } from "../../support/relayBatches"
import { OXIDE_WITHDRAWER, portalDomain, releaseL1, releaseNode } from "../../support/releaseReads"
import { setIdentity } from "../../support/identity"
import { leaveTestPage, seedDeviceKeys, testCore } from "../../support/page"
import { openTestSession } from "../../support/session"
import { flush } from "../../support/signupFlowHarness"
import { PAYLINK_FRAGMENT } from "../../../../wallet-features/test/fixtures/scanPayloads"

const { registrationDepositTarget } = await import(
  "@obsidion/wallet-features/flows/registration/registrationDepositTarget"
)
const { enterWithPasskey } = await import(
  "@obsidion/wallet-features/flows/onboarding/oxideOnboarding"
)
const { linkIdentity } = await import("@obsidion/wallet-features/flows/paylink/linkIdentity")
const { registrationSlice } = await import(
  "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
)
const { ticketSignupContinuation } = await import(
  "@obsidion/wallet-features/flows/paylink/ticketContinuation"
)
const { registrationOffer } = await import("@obsidion/wallet-features/registration/registrationAsk")
const {
  composeWireNameHash,
  createRegistrationSipaDeriver,
  credentialIdToMetadata,
  deriveRegistrationAddress,
  fixed,
  isTicketSignup,
  loadRecords,
  recoverySecret,
  sealMasterKey,
  stashClaimLink,
} = await import("@obsidion/front-core")
const { accountRecordEntries, backupKeyEntry, backupPointerEntry, deriveMskFromPrfOutput } =
  await import("@obsidion/sdk")
const { computeSIPAAddress } = await import("@obsidion/l1-contracts/sipa_factory.js")

/** The account's L2 address: a field element, as the self resolver reads it. */
const ADDR = `0x${"0a".repeat(32)}`
const account = {
  getAddress: () => ({ toString: () => ADDR }),
  getCompleteAddress: () => ({ toString: () => `${ADDR}:complete` }),
}
/** The catalog's account factory, which the record names. */
const FACTORY = `0x${"11".repeat(20)}` as Address
const IMPLEMENTATION = `0x${"b2".repeat(20)}` as Address
const FEE_JAR = `0x${"6a".repeat(20)}`
const TUPLE = {
  rollupVersion: "1",
  registry: `0x${"22".repeat(20)}`,
  ensDomain: "zkmoney.eth",
  token: `0x${"44".repeat(20)}`,
  portal: `0x${"12".repeat(20)}`,
  registrationSIPAFactory: `0x${"13".repeat(20)}`,
  forwardingTable: `0x${"14".repeat(20)}`,
  accountFactory: FACTORY,
  l2Token: `0x${"0b".repeat(32)}`,
}
const ENV = {
  registry: TUPLE.registry as Address,
  factory: FACTORY,
  ensDomain: TUPLE.ensDomain,
  resolverOperator: `0x${"f9".repeat(20)}` as Address,
  rollupVersion: 1n,
  l1ChainId: 11155111,
  feeToken: TUPLE.token as Address,
  namePortalRecipient: `0x${"00".repeat(32)}` as Hex,
  entryPoint: `0x${"43".repeat(20)}` as Address,
}
/** L1 as the SIPA factory answers it: its implementation, and the clone address it predicts. */
const publicClient = {
  readContract: async ({
    address,
    functionName,
    args,
  }: {
    address: Address
    functionName: string
    args: readonly [Hex, Hex, boolean]
  }) =>
    functionName === "predictSIPA"
      ? computeSIPAAddress(address, {
          implementation: IMPLEMENTATION,
          intentHash: args[0],
          recoveryCommitment: args[1],
          resweepable: args[2],
        })
      : IMPLEMENTATION,
} as unknown as PublicClient
const deriver = createRegistrationSipaDeriver({ publicClient, env: ENV, tuple: TUPLE as never })
/** The fee the signup committed, and the one a claim made today would quote instead. */
const SIGNED_FEE = 5n * 10n ** 18n
const TODAY_FEE = 7n * 10n ** 18n

const keyOf = (pubkey: string) =>
  ({ qx: `0x${pubkey.slice(0, 64)}`, qy: `0x${pubkey.slice(64)}` } as const)

/** The signup on the first browser: its passkeys, the address it derived, and the record it wrote,
 *  with the `terms` it was signed on and where each passkey lives, when it wrote them. */
async function signedUp(
  terms?: AccountRecord["terms"],
  facts: { root?: PasskeyFacts; backup?: PasskeyFacts } = {},
) {
  const ceremony = new FakePasskeyCeremony({ route: "local", manager: "icloud" })
  const root = await serviceOver(ceremony).createPasskey("@alice")
  const backup = await serviceOver(ceremony).createPasskey("@alice")
  const owner = accountOf(root.secretKey)
  const envelope = await sealMasterKey({
    masterKey: new Uint8Array(root.secretKey.toBuffer()),
    prfOutput: ceremony.prfFor(backup.credentialId, "first"),
    slot: "first",
    account: owner,
    credentialId: backup.credentialId,
  })
  const envelopeHex = `0x${Buffer.from(envelope).toString("hex")}` as Hex
  const backupEntry = backupKeyEntry({
    pubkey: keyOf(backup.pubkey),
    credentialId: credentialIdToMetadata(backup.credentialId),
    envelope: envelopeHex,
  })
  const nameHash = composeWireNameHash("alice", ENV.ensDomain)
  const original = await deriveRegistrationAddress(
    { masterSecret: root.secretKey, l2Address: ADDR as Hex, deriveRegistrationSipa: deriver },
    owner,
    nameHash,
    SIGNED_FEE,
  )
  const record = {
    sequence: 1n,
    rollupVersion: 1n,
    factory: FACTORY,
    tag: "alice",
    fee: SIGNED_FEE,
    salt: original.derivation.sharedSecretSalt,
    keys: [
      {
        key: keyOf(root.pubkey),
        metadata: credentialIdToMetadata(root.credentialId),
        ...(facts.root && { facts: facts.root }),
      },
      { ...backupEntry, ...(facts.backup && { facts: facts.backup }) },
    ],
    ...(terms ? { terms } : {}),
  }
  const backupCandidate = deriveMskFromPrfOutput(ceremony.prfFor(backup.credentialId, "first"))
  const logs = recoveryLogsHolding([
    ...(await accountRecordEntries(recoverySecret(root.secretKey), record)),
    await backupPointerEntry(recoverySecret(backupCandidate), {
      account: owner,
      envelope: envelopeHex,
      key: keyOf(backup.pubkey),
    }),
  ])
  const set = [root.pubkey, backup.pubkey]
  const derive = async (msk: Fr, keys: readonly string[]) =>
    msk.equals(root.secretKey) && keys.join() === set.join() ? ADDR : "0xbb"
  /** The `SIPA` event the signup's broadcast sent the account, as its PXE holds it. */
  const published = (intentHash: Hex) => ({
    event: {
      shared_secret_salt: BigInt(original.derivation.sharedSecretSalt),
      resweepable: false,
      intent_hash_hi: BigInt(intentHash) >> 128n,
      intent_hash_lo: BigInt(intentHash) & ((1n << 128n) - 1n),
    },
  })
  const events = [published(original.derivation.registration)]
  const wallet = {
    deriveAccountAddress: derive,
    createObsidionAccount: async () => account,
    getPrivateEvents: async () => events,
    atAnchor: async (read: () => Promise<unknown>) => ({ value: await read(), anchorBlock: 0 }),
    // The PXE holds the token that sent the event.
    pxe: {
      getContractInstance: async () => ({ originalContractClassId: "0xc1a55" }),
      getContractArtifact: async () => ({}),
    },
    node: {},
    networkId: "0xnet",
  }
  return { ceremony, root, backup, owner, backupEntry, original, logs, events, wallet }
}

/** A second browser, with nothing stored, signing in with `credentialId`, its L1 answering `oxideEnv`. */
async function signInWith(
  up: Awaited<ReturnType<typeof signedUp>>,
  credentialId: string,
  oxideEnv = async () => ({ tuple: TUPLE, env: ENV, publicClient }),
  discovery: () => Promise<unknown> = async () => ({}),
) {
  h.service = serviceOver(up.ceremony)
  openTestSession({ auth: h.service })
  up.ceremony.asserts.length = 0
  up.ceremony.opts.assertOverride = () => credentialId
  const browser = {
    ...(page as object),
    now: () => Date.now(),
    chain: fakeReads({
      oxideTuple: async () => TUPLE,
      oxideEnv,
    }),
    recoveryLogs: up.logs,
  } as never
  return enterWithPasskey(up.wallet as never, browser, undefined, {
    signIn: {
      get accounts() {
        return signInDeps.accounts
      },
      get session() {
        return signInDeps.session
      },
      handOff: signInDeps.handOff,
      // The committed session's PXE SIPA discovery, set up by `discovery`.
      commit: async (...args: Parameters<typeof signInDeps.commit>) => {
        const committed = await signInDeps.commit(...args)
        if (committed)
          Object.defineProperty(committed.session, "sipaDiscovery", {
            configurable: true,
            value: () => ({ ready: discovery }),
          })
        return committed
      },
    },
    contractService: { getArtifactForContract: async () => ({}) } as never,
    gate: gateFor().gate,
    tiers: masterKeyOnly(up.root.secretKey),
    chooser: true,
    lookup: async () => ({ kind: "notFound" as const }),
  })
}

/** The tab a reopened link is stashed on. */
const tab = new Map<string, string>()
vi.stubGlobal("sessionStorage", {
  getItem: (key: string) => tab.get(key) ?? null,
  setItem: (key: string, value: string) => void tab.set(key, value),
  removeItem: (key: string) => void tab.delete(key),
})

signInHooks()
// Each case signs a new account in.
afterEach(leaveTestPage)

describe("a sign-in into an unfinished registration restores it from the account record", () => {
  it.each(["backup", "sign-up"] as const)(
    "the %s passkey picks it up at the address its broadcast published, at the signed fee",
    async (which) => {
      const up = await signedUp()
      const result = await signInWith(
        up,
        which === "backup" ? up.backup.credentialId : up.root.credentialId,
      )
      expect(result).toMatchObject({ entered: false, reason: "unclaimed", recordTag: "alice" })
      if (result.entered || result.reason !== "unclaimed") throw new Error("not unclaimed")
      const { registrations, sipaDeposits } = result.session
      const [restored, ...others] = await loadRecords(registrations.view)
      expect(others).toEqual([])
      // The address the signup derived, which a claim at today's fee would not give back.
      const today = await deriveRegistrationAddress(
        {
          masterSecret: up.root.secretKey,
          l2Address: ADDR as Hex,
          deriveRegistrationSipa: deriver,
        },
        up.owner,
        composeWireNameHash("alice", ENV.ensDomain),
        TODAY_FEE,
        up.original.derivation.sharedSecretSalt,
      )
      expect(today.derivation.sipaAddress).not.toBe(up.original.derivation.sipaAddress)
      expect(restored).toMatchObject({
        account: up.owner,
        tag: "alice",
        sipaAddress: up.original.derivation.sipaAddress,
        fee: SIGNED_FEE.toString(),
        phase: "awaiting_deposit",
        // The keys in the record's order: the sign-up passkey, then its backup.
        r1Key: keyOf(up.root.pubkey),
        credentialId: up.root.credentialId,
        backup: { pubkey: keyOf(up.backup.pubkey) },
        // The broadcast that wrote the record published this address: it is not published again.
        broadcast: true,
        tagConfirmed: true,
      })
      expect(result.restored).toEqual(restored)
      // The deposit sync watches the address. Its broadcast is filed as landed and unfunded, so
      // the funding owes it again and this browser requests the sweep.
      const deposit = await sipaDeposits.get(up.original.derivation.sipaAddress)
      expect(deposit).toMatchObject({
        phase: "broadcast",
        registrationFee: SIGNED_FEE.toString(),
        messageSecret: up.original.derivation.sharedSecretSalt,
        broadcast: {
          kind: "registration",
          source: { type: "registration", account: up.owner },
          state: "landed",
        },
      })
      expect(deposit?.broadcast?.fundedAt).toBeUndefined()
    },
  )

  it("a browser that holds the open registration restores nothing, and the sign-in resumes it as before", async () => {
    const up = await signedUp()
    const first = await signInWith(up, up.root.credentialId)
    if (first.entered || first.reason !== "unclaimed") throw new Error("not unclaimed")
    const held = await loadRecords(first.session.registrations.view)
    const again = await signInWith(up, up.root.credentialId)
    if (again.entered || again.reason !== "unclaimed") throw new Error("not unclaimed")
    expect(again).toMatchObject({ recordTag: "alice" })
    expect(again.restored).toBeUndefined()
    expect(await loadRecords(again.session.registrations.view)).toEqual(held)
  })

  it("a page that served another account restores nothing under it, and the reloaded page restores", async () => {
    // The page serves account A, whose session holds its stores.
    await seedDeviceKeys({ storageId: "storage-a" })
    const served = openTestSession()
    expect(testCore().current.served).toBe("storage-a")
    const up = await signedUp()
    const switched = await signInWith(up, up.root.credentialId)
    if (switched.entered || switched.reason !== "unclaimed") throw new Error("not unclaimed")
    expect(switched.restored).toBeUndefined()
    expect(await loadRecords(served.registrations.view)).toEqual([])
    expect(await loadRecords(switched.session.registrations.view)).toEqual([])
    // The page reloads for the account the sign-in committed, and enters it again.
    leaveTestPage()
    const again = await signInWith(up, up.root.credentialId)
    if (again.entered || again.reason !== "unclaimed") throw new Error("not unclaimed")
    expect(again.session.namespace.id).not.toBe("storage-a")
    expect(again.restored).toMatchObject({ sipaAddress: up.original.derivation.sipaAddress })
  })

  it("a restore whose L1 read fails restores nothing, and the sign-in goes on as before", async () => {
    const up = await signedUp()
    const result = await signInWith(up, up.root.credentialId, async () => {
      throw new Error("L1 unreachable")
    })
    if (result.entered || result.reason !== "unclaimed") throw new Error("not unclaimed")
    expect(result).toMatchObject({ recordTag: "alice" })
    expect(result.restored).toBeUndefined()
    expect(await loadRecords(result.session.registrations.view)).toEqual([])
  })

  it("a sign-in whose L1 selects another resolver operator today restores nothing, since no broadcast published that address", async () => {
    const up = await signedUp()
    const moved = { ...ENV, resolverOperator: `0x${"f8".repeat(20)}` as Address }
    const result = await signInWith(up, up.root.credentialId, async () => ({
      tuple: TUPLE,
      env: moved,
      publicClient,
    }))
    if (result.entered || result.reason !== "unclaimed") throw new Error("not unclaimed")
    // Today's derivation lands elsewhere than the address the signup's broadcast published.
    const today = await deriveRegistrationAddress(
      {
        masterSecret: up.root.secretKey,
        l2Address: ADDR as Hex,
        deriveRegistrationSipa: createRegistrationSipaDeriver({
          publicClient,
          env: moved,
          tuple: TUPLE as never,
        }),
      },
      up.owner,
      composeWireNameHash("alice", ENV.ensDomain),
      SIGNED_FEE,
      up.original.derivation.sharedSecretSalt,
    )
    expect(today.derivation.sipaAddress).not.toBe(up.original.derivation.sipaAddress)
    expect(result).toMatchObject({ recordTag: "alice" })
    expect(result.restored).toBeUndefined()
    expect(await loadRecords(result.session.registrations.view)).toEqual([])
    expect(await result.session.sipaDeposits.get(today.derivation.sipaAddress)).toBeUndefined()
  })

  it("a sign-in whose PXE cannot set up its SIPA discovery restores nothing", async () => {
    const up = await signedUp()
    const result = await signInWith(
      up,
      up.root.credentialId,
      async () => ({ tuple: TUPLE, env: ENV, publicClient }),
      async () => {
        throw new Error("no sponsor sender")
      },
    )
    if (result.entered || result.reason !== "unclaimed") throw new Error("not unclaimed")
    expect(result).toMatchObject({ recordTag: "alice" })
    expect(result.restored).toBeUndefined()
    expect(await loadRecords(result.session.registrations.view)).toEqual([])
  })

  it("a sign-in whose account holds no event of the record's broadcast restores nothing", async () => {
    const up = await signedUp()
    up.events.length = 0
    const result = await signInWith(up, up.root.credentialId)
    if (result.entered || result.reason !== "unclaimed") throw new Error("not unclaimed")
    expect(result).toMatchObject({ recordTag: "alice" })
    expect(result.restored).toBeUndefined()
    expect(await loadRecords(result.session.registrations.view)).toEqual([])
    expect(
      await result.session.sipaDeposits.get(up.original.derivation.sipaAddress),
    ).toBeUndefined()
  })

  it("the deposit screen the sign-in enters on asks for it at the address its broadcast published", async () => {
    const up = await signedUp()
    const result = await signInWith(up, up.backup.credentialId)
    if (result.entered || result.reason !== "unclaimed") throw new Error("not unclaimed")
    // The identity the sign-in saves as it enters the wallet.
    await setIdentity({ handle: "alice", address: ADDR, pending: true })
    assignReads(result.session.page.chain, { oxideTuple: async () => TUPLE })
    const target = registrationDepositTarget(result.session)
    const stop = target.subscribe(() => undefined)
    await flush()
    // Published by the broadcast that wrote the record, and minted here, so nothing withholds it.
    expect(target.get()).toMatchObject({
      kind: "registration",
      address: {
        address: up.original.derivation.sipaAddress,
        name: "alice",
        publishing: false,
        withheld: false,
      },
    })
    stop()
  })
})

describe("a restored registration keeps the terms it was signed on", () => {
  /** A hold the claim server still keeps. */
  const held = () => Math.floor(Date.now() / 1000) + 600
  /** A signed minimum whose floor is above the deposit asked by default, so the ask is the signed one. */
  const SIGNED_MIN = 25n * 10n ** 18n
  const unclaimed = async (terms?: AccountRecord["terms"]) => {
    const up = await signedUp(terms)
    const result = await signInWith(up, up.backup.credentialId)
    if (result.entered || result.reason !== "unclaimed") throw new Error("not unclaimed")
    return { up, result }
  }

  it("an old record with no terms restores with none", async () => {
    const { result } = await unclaimed()
    expect(result.restored).toBeDefined()
    expect(result.restored?.terms).toBeUndefined()
  })

  it("an L1 sign-up quotes its signed fee and floor, not the deposit asked today", async () => {
    const deadline = held()
    const { up, result } = await unclaimed({
      deadline,
      signed: { minDeposit: SIGNED_MIN, reduced: false },
    })
    expect(result.restored?.terms).toEqual({
      deadline,
      fee: SIGNED_FEE.toString(),
      minDeposit: SIGNED_MIN.toString(),
      feeWaived: false,
    })
    await setIdentity({ handle: "alice", address: ADDR, pending: true })
    const target = registrationDepositTarget(result.session)
    const stop = target.subscribe(() => undefined)
    await flush()
    const floor = registrationFloor({ fee: SIGNED_FEE, min: SIGNED_MIN })
    expect(target.get()).toMatchObject({
      address: { address: up.original.derivation.sipaAddress },
      fee: SIGNED_FEE,
      floor,
      ask: floor,
    })
    stop()
  })

  it("a ticket sign-up keeps its ticket, and its reopened link binds and pays", async () => {
    const deadline = held()
    const paylinkId = linkIdentity(PAYLINK_FRAGMENT)
    const { up, result } = await unclaimed({
      deadline,
      signed: { minDeposit: 0n, reduced: true },
      paylink: { id: paylinkId, deposit: false },
    })
    const terms = result.restored?.terms
    expect(terms).toEqual({
      deadline,
      fee: SIGNED_FEE.toString(),
      minDeposit: "0",
      feeWaived: true,
      paylinkFunded: true,
      paylinkId,
    })
    expect(isTicketSignup(terms)).toBe(true)
    expect(registrationOffer(terms)).toEqual({
      kind: "golden_ticket",
      funding: "paylink",
      paylinkId,
      blocked: false,
    })
    // The link reopened on this tab continues the signup on Home, ready to burn to its address.
    const sipa = up.original.derivation.sipaAddress
    const now = Date.now()
    stashClaimLink(result.session.page.platform.storage.tabStash, PAYLINK_FRAGMENT)
    expect(ticketSignupContinuation(result.session, PAYLINK_FRAGMENT, ADDR, [], now)).toMatchObject(
      {
        record: { sipaAddress: sipa },
        activation: { state: "ready", schedule: { fee: SIGNED_FEE, min: 0n } },
      },
    )
    // Its claim burns the signed schedule to the address, with nothing left to publish.
    const slice = await registrationSlice(
      {
        account,
        session: {
          registrations: result.session.registrations,
          sipaDeposits: result.session.sipaDeposits,
          wallet: fixed("wallet", { node: releaseNode({}) }),
          page: {
            now: () => now,
            chain: fakeReads({
              oxideTuple: async () => ({
                ...TUPLE,
                bridgeKey: "dai",
                feeJar: FEE_JAR,
                oxideWithdrawer: OXIDE_WITHDRAWER,
              }),
              multiStepExecutor: async () => EXECUTOR,
              ...l1Reads(releaseL1(sipa as Address)),
              portalDomain: async () => portalDomain(TUPLE.portal),
            }),
          },
        },
      } as never,
      20n * 10n ** 18n,
      relaySponsor({ railId: 2 }),
      now,
    )
    // The burn pays the address through the deployment's executor.
    expect(slice?.l1Recipient.toString().toLowerCase()).toBe(sipa.toLowerCase())
    expect(slice?.unpublished).toBeUndefined()
    expect(slice?.withdrawal).toMatchObject({
      executorPayout: { deployment: { executor: EXECUTOR }, fee: WITHDRAWAL_FEES.dai },
    })
    expect(slice?.deployment?.executor).toBe(EXECUTOR.address)
  })
})

describe("a restored account names where each passkey lives, as its record does", () => {
  const ONEPASSWORD: PasskeyFacts = {
    aaguid: ONEPASSWORD_AAGUID,
    securityKey: false,
    backupEligible: true,
  }
  const LEDGER: PasskeyFacts = {
    aaguid: LEDGER_NANO_X_AAGUID,
    securityKey: true,
    backupEligible: false,
  }
  /** This browser's record of the passkey `credentialId`, after the sign-in. */
  const stored = (result: Awaited<ReturnType<typeof signInWith>>, credentialId: string) => {
    if (result.entered || result.reason !== "unclaimed") throw new Error("not unclaimed")
    return backupRecordFor(result.session.device.get().passkeyMap, credentialId)
  }

  it.each(["sign-up", "backup"] as const)(
    "a 1Password sign-up passkey and a Ledger backup, signed in with the %s passkey",
    async (which) => {
      const up = await signedUp(undefined, { root: ONEPASSWORD, backup: LEDGER })
      // Each passkey's own assertion reports its backup flag, and the Ledger answers from outside
      // the phone, as a security key does.
      if (which === "backup") {
        up.ceremony.opts.backupEligible = false
        up.ceremony.opts.attachment = "cross-platform"
      }
      const result = await signInWith(
        up,
        which === "sign-up" ? up.root.credentialId : up.backup.credentialId,
      )
      const answering = which === "sign-up" ? up.root : up.backup
      const other = which === "sign-up" ? up.backup : up.root
      const facts = (passkey: typeof up.root) =>
        passkey === up.root
          ? { prfAaguid: ONEPASSWORD_AAGUID, backupEligible: true }
          : { prfAaguid: LEDGER_NANO_X_AAGUID, securityKey: true, backupEligible: false }
      expect(stored(result, answering.credentialId)).toMatchObject(facts(answering))
      expect(stored(result, other.credentialId)).toMatchObject(facts(other))
      // Home's rows, the sign-up passkey first: the 1Password passkey syncs, the Ledger lives on
      // the key.
      if (result.entered || result.reason !== "unclaimed") throw new Error("not unclaimed")
      const rows = selectAccountPasskeys(result.session.device.get(), "localhost", "alice")
      expect(rows).toEqual({
        root: { aaguid: ONEPASSWORD_AAGUID, securityKey: false, deviceBound: false },
        backup: { aaguid: LEDGER_NANO_X_AAGUID, securityKey: true, deviceBound: true },
      })
      expect(signupPasskeyRow(rows.root!)).toEqual({
        name: "1Password",
        detail: copy.passkey.synced,
      })
      expect(signupPasskeyRow(rows.backup!)).toEqual({
        name: copy.passkey.securityKey,
        detail: copy.passkey.securityKeyDetail,
      })
    },
  )

  it("an iCloud passkey that names no AAGUID keeps Apple's facts", async () => {
    const icloud = { aaguid: ZERO_AAGUID, securityKey: false, backupEligible: true }
    const up = await signedUp(undefined, { root: icloud, backup: icloud })
    const result = await signInWith(up, up.root.credentialId)
    for (const passkey of [up.root, up.backup]) {
      const record = stored(result, passkey.credentialId)
      expect(record).toMatchObject({ prfAaguid: ZERO_AAGUID, backupEligible: true })
      expect(record?.securityKey).toBeUndefined()
    }
  })

  it("the answering passkey's own assertion outranks the record's backup flag", async () => {
    const up = await signedUp(undefined, {
      root: { ...ONEPASSWORD, backupEligible: false },
      backup: LEDGER,
    })
    up.ceremony.opts.backupEligible = true
    const result = await signInWith(up, up.root.credentialId)
    expect(stored(result, up.root.credentialId)).toMatchObject({
      prfAaguid: ONEPASSWORD_AAGUID,
      backupEligible: true,
    })
  })

  it("an older record that names nothing writes nothing, so where it lives stays unknown", async () => {
    const up = await signedUp()
    const result = await signInWith(up, up.root.credentialId)
    // The answering passkey keeps only what its assertion proves; the other, nothing.
    expect(stored(result, up.root.credentialId)).toMatchObject({ backupEligible: true })
    const other = stored(result, up.backup.credentialId)
    expect(other).toBeDefined()
    expect(other?.prfAaguid).toBeUndefined()
    expect(other?.securityKey).toBeUndefined()
    expect(other?.backupEligible).toBeUndefined()
    for (const passkey of [up.root, up.backup]) {
      expect(stored(result, passkey.credentialId)?.prfAaguid).toBeUndefined()
      expect(stored(result, passkey.credentialId)?.securityKey).toBeUndefined()
    }
    // Home names the backup plainly, never as this device.
    if (result.entered || result.reason !== "unclaimed") throw new Error("not unclaimed")
    const { backup } = selectAccountPasskeys(result.session.device.get(), "localhost", "alice")
    expect(signupPasskeyRow(backup!)).toEqual({ name: copy.passkey.unknown })
  })
})
