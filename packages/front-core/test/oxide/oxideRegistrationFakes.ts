// The registration machine's collaborators, faked at their boundaries, over a real store.
import { createPace } from "@obsidion/core/cadence"
import { LEDGER_NANO_X_AAGUID, ONEPASSWORD_AAGUID } from "@obsidion/core/constants"
import type { PasskeyFacts } from "@obsidion/sdk"
import { vi } from "vitest"
import { type Address, type Hex, zeroAddress } from "viem"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { encodeRecord, loadRecords } from "../../src/engine/store/persistentStore"
import { createRegistrations, registrationAt } from "../../src/engine/registration/registrations"
import type {
  PendingRegistrationRecord,
  RegistrationTerms,
} from "../../src/engine/registration/registrationRecord"
import { createSipaDeposits } from "../../src/engine/deposits/sipaDeposits"
import { createTurn } from "../../src/engine/store/turns"
import {
  encodeRegistrationData,
  encodeUserRecord,
  registrationCommitment,
} from "../../src/oxide/oxideRegistrationData"
import type {
  OxideRegistrationEnv,
  OxideSignDeps,
  RegistrationDepositReader,
  RegistrationDerivation,
} from "../../src/oxide/oxideRegistration"
import type { RegistrationIntent } from "@obsidion/core/types"

export const MSK = { toString: () => `0x${"ab".repeat(32)}` }
export const REGISTRY = "0x10ec7842a2c21f1c74ba180f4ee63fc0fc3ac8e5" as Address
export const AMR = "0x22ec7842a2c21f1c74ba180f4ee63fc0fc3ac8e5" as Address
export const OTHER_SIPA = "0x44ec7842a2c21f1c74ba180f4ee63fc0fc3ac8e5" as Address
export const FEE_TOKEN = "0x6504692a7e5535ba2786fe4575c2363f7e87b0a4" as Address
export const FACTORY = "0x00000000000000000000000000000000000000f0" as Address
export const RESOLVER = "0x00000000000000000000000000000000000000e0" as Address
export const OWNER = "0x00000000000000000000000000000000000000a1" as Address
export const SIPA = "0x00000000000000000000000000000000000000b2" as Address
export const REGISTRATION_SIPA = "0x00000000000000000000000000000000000000c5" as Address
export const L2 = `0x${"cd".repeat(32)}` as Hex
export const NO_NAME = `0x${"00".repeat(32)}` as Hex

export const RECORD: RegistrationIntent = {
  owner: OWNER,
  nameHash: `0x${"11".repeat(32)}`,
  record: {
    l2Address: L2,
    rollupVersion: 4127419662n,
    sharedSecretCommitment: `0x${"5e".repeat(32)}`,
    resolverOperator: RESOLVER,
  },
  fee: 1n,
  recipientCommitment: `0x${"ef".repeat(32)}`,
  namePortalRecipient: `0x${"cd".repeat(32)}`,
}

export const RECORD_DATA = encodeUserRecord(RECORD.owner, RECORD.nameHash, RECORD.record)

export const ENV: OxideRegistrationEnv = {
  registry: REGISTRY,
  factory: FACTORY,
  ensDomain: "zk.money",
  resolverOperator: RESOLVER,
  rollupVersion: 4127419662n,
  l1ChainId: 31337,
  feeToken: FEE_TOKEN,
  namePortalRecipient: `0x${"cd".repeat(32)}`,
  entryPoint: "0x4337084d9e255ff0702461cf8895ce9e3b5ff108" as Address,
}

export const R1KEY = { qx: `0x${"a1".repeat(32)}` as Hex, qy: `0x${"a2".repeat(32)}` as Hex }
export const CREDENTIAL_ID = "Y3JlZC1pZC0wMDE"
export const BACKUP = {
  pubkey: { qx: `0x${"b1".repeat(32)}` as Hex, qy: `0x${"b2".repeat(32)}` as Hex },
  credentialId: `0x${"c3".repeat(20)}` as Hex,
  envelope: `0x01${"e4".repeat(61)}` as Hex,
}
/** Where the device recorded the fakes' passkeys: the sign-up key in 1Password, the backup on a Ledger. */
export const passkeyFactsOf = (key: typeof R1KEY): PasskeyFacts | undefined =>
  key.qx === R1KEY.qx
    ? { aaguid: ONEPASSWORD_AAGUID, securityKey: false, backupEligible: true }
    : key.qx === BACKUP.pubkey.qx
    ? { aaguid: LEDGER_NANO_X_AAGUID, securityKey: true, backupEligible: false }
    : undefined
/** The backup's credential id as its own session names it (base64url). */
export const BACKUP_CREDENTIAL = Buffer.from(BACKUP.credentialId.slice(2), "hex").toString(
  "base64url",
)
/** A registration SIPA implementation built before oxide raised the R1 install limits. */
export const EARLIER_R1_GAS = {
  verification: 50_000n,
  callBase: 85_000n,
  callPerWord: 30_000n,
  batchCall: 20_000n,
}

export const DERIVATION: RegistrationDerivation = {
  sipaAddress: SIPA,
  sipaArgs: {
    implementation: REGISTRATION_SIPA,
    intentHash: registrationCommitment(RECORD),
    recoveryCommitment: `0x${"00".repeat(32)}`,
    resweepable: false,
  },
  origin: {
    protocol: "factory",
    sipaFactory: zeroAddress,
    implementation: REGISTRATION_SIPA,
    intentHash: registrationCommitment(RECORD),
    recoveryCommitment: `0x${"00".repeat(32)}`,
    forwardingTable: zeroAddress,
    recoveryAccount: OWNER,
    accountFactory: ENV.factory,
    resweepable: false,
  },
  recipient: L2,
  sharedSecretSalt: `0x${"01".repeat(32)}`,
  recipientCommitment: `0x${"02".repeat(32)}`,
  registrationData: encodeRegistrationData(RECORD),
  recordData: RECORD_DATA,
  registration: registrationCommitment(RECORD),
  stealthScalar: 42n,
}

/** A stand-in handover of the right size. L1 emits it without reading it. */
export const HANDOVER = `0x01${"ab".repeat(1713)}` as Hex

export const CLAIM = {
  signature: `0x${"cc".repeat(65)}` as Hex,
  nonce: "1",
  deadline: "9999999999",
}

/** A ticket signup's terms, signed on the reduced schedule at the fee `scheduleFee` prices. */
export const TICKET_TERMS = {
  deadline: 9,
  fee: "1",
  minDeposit: "0",
  feeWaived: true,
  paylinkFunded: true,
  paylinkId: `0x${"ab".repeat(32)}`,
  paylinkAmount: "5",
  proverTip: "2",
} satisfies RegistrationTerms

/** A record as a session at SIPA writes it. */
export const recordAt = (
  over: Partial<PendingRegistrationRecord> = {},
): PendingRegistrationRecord => ({
  account: OWNER,
  tag: "alice",
  nameHash: RECORD.nameHash,
  l2Address: L2,
  r1Key: R1KEY,
  credentialId: CREDENTIAL_ID,
  l1ChainId: 31337,
  sipaAddress: SIPA,
  fee: "1",
  depositToken: FEE_TOKEN,
  broadcast: true,
  phase: "awaiting_deposit",
  retries: 0,
  startTime: 0,
  ...over,
})

/** The account's registrations and deposits, holding `records` as saved. */
export function registrationStore(records: readonly PendingRegistrationRecord[] = []) {
  const backend = memoryBackend(
    new Map(
      records.map((r) => [`acct/registrations/${r.sipaAddress.toLowerCase()}`, encodeRecord(r)]),
    ),
  )
  const db = openDatabase(backend)
  const deposits = createSipaDeposits({ db, account: true, now: () => Date.now() })
  const registrations = createRegistrations({
    db,
    legacy: db,
    deposits,
    account: true,
    now: () => Date.now(),
  })
  const at = async (sipa: string) => registrationAt(await loadRecords(registrations.view), sipa)
  return { registrations, sipaDeposits: deposits, at }
}

const l1Reads = () => ({
  predictAccountAddress: vi.fn(async () => OWNER),
  readUserAddress: vi.fn(async () => zeroAddress as Address),
  readNameOf: vi.fn(async () => NO_NAME),
  readAccountMetadataRegistry: vi.fn(async () => AMR),
  readUserRecord: vi.fn(async () => ({ ...RECORD.record, l2Address: L2 })),
  readR1InstallGas: vi.fn(async () => EARLIER_R1_GAS),
  getCode: vi.fn(async () => "0x"),
  readAuthKeys: vi.fn(async () => []),
})

export function sessionDeps(over: Partial<Record<string, unknown>> = {}) {
  const store = registrationStore()
  const signDomain = vi.fn(async () => CLAIM)
  const l1 = l1Reads()
  const deps = {
    tag: "alice",
    env: ENV,
    masterSecret: MSK,
    l2Address: L2,
    accountService: { signDomain },
    scheduleFee: async () => 1n,
    r1Key: R1KEY,
    credentialId: CREDENTIAL_ID,
    passkeyFacts: () => undefined,
    l1,
    deriveRegistrationSipa: vi.fn(async () => DERIVATION),
    sealResolverSharedSecret: vi.fn(async () => HANDOVER),
    registrations: store.registrations,
    turn: createTurn(),
    now: () => Date.now(),
    ...over,
  }
  return { deps: deps as never, ...store, signDomain, l1 }
}

export function resumeDeps(
  record: Partial<PendingRegistrationRecord>,
  over: Partial<Record<string, unknown>> = {},
  others: readonly PendingRegistrationRecord[] = [],
) {
  const full = recordAt(record)
  const store = registrationStore([full, ...others])
  const deposits = {
    readFunding: vi.fn<RegistrationDepositReader["readFunding"]>(async () => []),
    readBalance: vi.fn<RegistrationDepositReader["readBalance"]>(async () => 0n),
    readSweeps: vi.fn<RegistrationDepositReader["readSweeps"]>(async () => []),
    floor: vi.fn<RegistrationDepositReader["floor"]>(async () => 10n),
    scheduleFee: vi.fn<RegistrationDepositReader["scheduleFee"]>(async () => 1n),
  } satisfies RegistrationDepositReader
  const l1 = l1Reads()
  const deps = {
    env: ENV,
    l1,
    deposits,
    registrations: store.registrations,
    close: async (r: PendingRegistrationRecord, event: never) =>
      void (await store.registrations.apply(r.sipaAddress, event)),
    turn: createTurn(),
    pace: createPace(),
    now: () => Date.now(),
    ...over,
  }
  return { deps: deps as never, ...store, record: full, deposits, l1 }
}

/** The unlocked wallet's sign deps, over a claim server the test can steer. */
export function signDeps(
  signDomain = vi.fn(async (): Promise<unknown> => CLAIM),
  nonDiscoverable: readonly (typeof R1KEY)[] = [],
  passkeyFacts: (key: typeof R1KEY) => PasskeyFacts | undefined = () => undefined,
) {
  return {
    masterSecret: MSK,
    accountService: { signDomain },
    r1Key: R1KEY,
    credentialId: CREDENTIAL_ID,
    nonDiscoverable: (key: typeof R1KEY) =>
      nonDiscoverable.some((k) => k.qx === key.qx && k.qy === key.qy),
    passkeyFacts,
    l1: {
      readAccountMetadataRegistry: vi.fn(async () => AMR),
      readR1InstallGas: vi.fn(async () => EARLIER_R1_GAS),
      getCode: vi.fn(async () => "0x"),
      readAuthKeys: vi.fn(async () => []),
    },
    deriveRegistrationSipa: vi.fn(async () => DERIVATION),
    sealResolverSharedSecret: vi.fn(async () => HANDOVER),
  } as never as OxideSignDeps & { accountService: { signDomain: typeof signDomain } }
}
