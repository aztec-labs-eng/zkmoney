/**
 * Recovery entries on a real node: one Noticeboard `post` call writes up to eight entries, a longer
 * write takes a second call, and each reader finds its entries by their siloed tags.
 *
 * Run:
 *   pnpm test:sandbox test/recovery/recoveryNotices.sandbox.test.ts
 */
import { beforeAll, describe, expect, it } from "vitest"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { bytesToHex, getAddress, hexToBytes, type Hex } from "viem"
import type { ContractService } from "../../src/index.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import {
  type AccountRecord,
  accountRecordEntries,
  backupPointerEntry,
  credentialListEntries,
  type RecoveryEntry,
  RecoveryEntryKind,
  type RecoveryKey,
  recoveryKey,
} from "../../src/services/recovery/recoveryEntries.js"
import { noticeboardPostInteractions } from "../../src/services/noticeboard/noticeboard.js"
import {
  openAccountRecord,
  openBackupPointer,
  openCredentialList,
  recoveryPayloads,
} from "../../src/services/recovery/recoveryNotices.js"
import { TIMEOUT } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"

type Classes = Parameters<typeof recoveryPayloads>[1]
type Node = Parameters<typeof recoveryPayloads>[0]

/** What a reader holding `secret` opens of the logs under its tag. */
async function readOpened<T>(
  node: Node,
  classes: Classes,
  kind: RecoveryEntryKind,
  secret: Uint8Array,
  open: (key: RecoveryKey, payloads: Fr[][]) => T,
): Promise<T> {
  const key = await recoveryKey(kind, secret)
  return open(key, await recoveryPayloads(node, classes, key))
}
const readAccountRecord = (node: Node, classes: Classes, secret: Uint8Array) =>
  readOpened(node, classes, RecoveryEntryKind.AccountRecord, secret, openAccountRecord)
const readBackupPointer = (node: Node, classes: Classes, secret: Uint8Array) =>
  readOpened(node, classes, RecoveryEntryKind.BackupPointer, secret, openBackupPointer)
const readCredentialList = (node: Node, classes: Classes, nameHash: Hex) =>
  readOpened(
    node,
    classes,
    RecoveryEntryKind.CredentialList,
    hexToBytes(nameHash),
    openCredentialList,
  )

const random = (length: number) => crypto.getRandomValues(new Uint8Array(length))
const randomHex = (length: number): Hex => bytesToHex(random(length))

const record = (sequence: bigint): AccountRecord => ({
  sequence,
  rollupVersion: 1n,
  factory: getAddress(randomHex(20)),
  tag: "recovery",
  fee: 5_000_000n,
  keys: [
    { key: { qx: randomHex(32), qy: randomHex(32) }, metadata: randomHex(128) },
    { key: { qx: randomHex(32), qy: randomHex(32) }, metadata: randomHex(33 + 62 + 128) },
  ],
})

let wallet: ObsidionWalletTest
let contractService: ContractService
let sponsored: SponsoredFeePaymentMethod
let node: AztecNode
let from: AztecAddress

beforeAll(async () => {
  const setup = await setupTest()
  wallet = setup.wallet
  contractService = setup.contractService
  sponsored = setup.sponsoredFeePaymentMethod
  node = setup.node
  from = setup.accounts[0]!.getAddress()
}, TIMEOUT)

async function post(entries: RecoveryEntry[]) {
  const calls = await noticeboardPostInteractions(wallet, contractService, entries)
  for (const call of calls) await call.send({ from, fee: { paymentMethod: sponsored } })
  return calls.length
}

describe("recovery entries on the Noticeboard (sandbox)", () => {
  it(
    "writes a sign-up's record, pointer and credential list in one call",
    async () => {
      const masterSecret = random(32)
      const prf = random(32)
      const nameHash = randomHex(32)
      const written = record(1n)
      const pointer = {
        account: getAddress(randomHex(20)),
        envelope: randomHex(62),
        key: { qx: randomHex(32), qy: randomHex(32) },
      }
      const nonDiscoverable = randomHex(64)
      const entries = [
        ...(await accountRecordEntries(masterSecret, written)),
        await backupPointerEntry(prf, pointer),
        ...(await credentialListEntries(nameHash, [nonDiscoverable])),
      ]
      expect(entries).toHaveLength(4)
      expect(await post(entries)).toBe(1)

      expect(await readAccountRecord(node, contractService, masterSecret)).toEqual(written)
      expect(await readBackupPointer(node, contractService, prf)).toEqual(pointer)
      expect(await readCredentialList(node, contractService, nameHash)).toEqual([nonDiscoverable])
    },
    TIMEOUT,
  )

  it(
    "takes a second call past eight entries, and a later snapshot replaces the record",
    async () => {
      const masterSecret = random(32)
      const later = record(4n)
      const entries = [
        ...(await accountRecordEntries(masterSecret, record(1n))),
        ...(await accountRecordEntries(masterSecret, record(2n))),
        ...(await accountRecordEntries(masterSecret, record(3n))),
        ...(await accountRecordEntries(masterSecret, later)),
        await backupPointerEntry(random(32), {
          account: getAddress(randomHex(20)),
          envelope: randomHex(62),
          key: { qx: randomHex(32), qy: randomHex(32) },
        }),
      ]
      expect(entries).toHaveLength(9)
      expect(await post(entries)).toBe(2)
      expect(await readAccountRecord(node, contractService, masterSecret)).toEqual(later)
    },
    TIMEOUT,
  )
})
