// @vitest-environment node
/**
 * A fresh-browser sign-in into an account whose registration broadcast landed but never settled: the
 * account record that broadcast wrote names the tag, the fee and the salt, so the sign-in picks the
 * registration up at the address that broadcast published, with either passkey, and owes nothing.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { Address, Hex, PublicClient } from "viem"
import { afterEach, describe, expect, it } from "vitest"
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
import { fakeReads } from "../../support/fakeReads"
import { setIdentity } from "../../support/identity"
import { leaveTestPage } from "../../support/page"
import { openTestSession } from "../../support/session"
import { flush } from "../../support/signupFlowHarness"

const { registrationDepositTarget } = await import(
  "@obsidion/wallet-features/flows/registration/registrationDepositTarget"
)
const { enterWithPasskey } = await import(
  "@obsidion/wallet-features/flows/onboarding/oxideOnboarding"
)
const {
  composeWireNameHash,
  createRegistrationSipaDeriver,
  credentialIdToMetadata,
  deriveRegistrationAddress,
  loadRecords,
  recoverySecret,
  sealMasterKey,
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
const TUPLE = {
  rollupVersion: "1",
  registry: `0x${"22".repeat(20)}`,
  ensDomain: "zkmoney.eth",
  token: `0x${"44".repeat(20)}`,
  portal: `0x${"12".repeat(20)}`,
  registrationSIPAFactory: `0x${"13".repeat(20)}`,
  forwardingTable: `0x${"14".repeat(20)}`,
  accountFactory: FACTORY,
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

/** The signup on the first browser: its passkeys, the address it derived, and the record it wrote. */
async function signedUp() {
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
      { key: keyOf(root.pubkey), metadata: credentialIdToMetadata(root.credentialId) },
      backupEntry,
    ],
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
  const wallet = {
    deriveAccountAddress: derive,
    createObsidionAccount: async () => account,
    networkId: "0xnet",
  }
  return { ceremony, root, backup, owner, backupEntry, original, logs, wallet }
}

/** A second browser, with nothing stored, signing in with `credentialId`. */
async function signInWith(up: Awaited<ReturnType<typeof signedUp>>, credentialId: string) {
  h.service = serviceOver(up.ceremony)
  openTestSession({ auth: h.service })
  up.ceremony.asserts.length = 0
  up.ceremony.opts.assertOverride = () => credentialId
  const browser = {
    ...(page as object),
    now: () => Date.now(),
    chain: fakeReads({
      oxideTuple: async () => TUPLE,
      oxideEnv: async () => ({ tuple: TUPLE, env: ENV, publicClient }),
    }),
    recoveryLogs: up.logs,
  } as never
  return enterWithPasskey(up.wallet as never, browser, undefined, {
    signIn: signInDeps,
    contractService: {} as never,
    gate: gateFor().gate,
    tiers: masterKeyOnly(up.root.secretKey),
    chooser: true,
    lookup: async () => ({ kind: "notFound" as const }),
  })
}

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
        // The broadcast that wrote the record published this address: nothing broadcasts again.
        broadcast: true,
        tagConfirmed: true,
      })
      expect(result.restored).toEqual(restored)
      // The deposit sync watches the address, and no broadcast is owed on it.
      const deposit = await sipaDeposits.get(up.original.derivation.sipaAddress)
      expect(deposit).toMatchObject({
        phase: "broadcast",
        registrationFee: SIGNED_FEE.toString(),
        messageSecret: up.original.derivation.sharedSecretSalt,
      })
      expect(deposit?.broadcast).toBeUndefined()
    },
  )

  it("the deposit screen the sign-in enters on asks for it at the address its broadcast published", async () => {
    const up = await signedUp()
    const result = await signInWith(up, up.backup.credentialId)
    if (result.entered || result.reason !== "unclaimed") throw new Error("not unclaimed")
    // The identity the sign-in saves as it enters the wallet.
    await setIdentity({ handle: "alice", address: ADDR, pending: true })
    const target = registrationDepositTarget(result.session)
    const stop = target.subscribe(() => undefined)
    await flush()
    expect(target.get()).toMatchObject({
      kind: "registration",
      address: { address: up.original.derivation.sipaAddress, name: "alice", publishing: false },
    })
    stop()
  })
})
