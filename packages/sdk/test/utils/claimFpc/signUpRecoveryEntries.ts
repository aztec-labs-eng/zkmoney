import { bytesToHex, getAddress, type Hex } from "viem"

import {
  accountRecordEntries,
  backupPointerEntry,
  credentialListEntries,
} from "../../../src/services/recovery/recoveryEntries.js"

const random = (length: number) => crypto.getRandomValues(new Uint8Array(length))
const randomHex = (length: number): Hex => bytesToHex(random(length))

/**
 * A sign-up's entries with WebAuthn's longest device credential id: the account record with both
 * keys and a ticket's signed terms, the backup's pointer, and the credential list.
 */
export async function signUpRecoveryEntries() {
  const deviceId = randomHex(1023)
  const backupId = randomHex(128)
  return [
    ...(await accountRecordEntries(random(32), {
      sequence: 1n,
      rollupVersion: 1n,
      factory: getAddress(randomHex(20)),
      tag: "a".repeat(31),
      fee: 5_000_000n,
      salt: randomHex(32),
      keys: [
        {
          key: { qx: randomHex(32), qy: randomHex(32) },
          metadata: deviceId,
          facts: { aaguid: crypto.randomUUID(), securityKey: false, backupEligible: true },
        },
        {
          key: { qx: randomHex(32), qy: randomHex(32) },
          // The backup key's metadata: its envelope prefix and a 128-byte credential id.
          metadata: randomHex(33 + 62 + 128),
          facts: { aaguid: crypto.randomUUID(), securityKey: true, backupEligible: false },
        },
      ],
      terms: {
        deadline: 4_000_000_000,
        signed: { minDeposit: 0n, reduced: true },
        paylink: { id: randomHex(32), deposit: false },
      },
    })),
    await backupPointerEntry(random(32), {
      account: getAddress(randomHex(20)),
      envelope: randomHex(62),
      key: { qx: randomHex(32), qy: randomHex(32) },
    }),
    ...(await credentialListEntries(randomHex(32), [deviceId, backupId])),
  ]
}
