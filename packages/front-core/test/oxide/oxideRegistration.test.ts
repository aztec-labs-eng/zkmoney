// @vitest-environment node
/**
 * Deposit-gated registration: the D2 registration-SIPA payload encoding and
 * the session that commits a record. Collaborators are faked at their boundaries over a real store.
 */

import { describe, expect, it, vi } from "vitest"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { type Address, type Hex, getAddress, hexToBytes, keccak256, recoverAddress } from "viem"
import { buildR1InstallUserOp } from "@obsidion/l1-contracts/r1_install.js"
import { computeUserOpHash } from "@obsidion/l1-contracts/entrypoint.js"
import { decodeRegistrationIntentData } from "@obsidion/l1-contracts/intent.js"

import {
  encodeRegistrationData,
  registrationCommitment,
  consentDigest,
} from "../../src/oxide/oxideRegistrationData"
import { deriveBootstrapKey } from "../../src/oxide/oxideAccountKeys"
import { WalletError } from "../../src/engine/errors"
import { startOxideRegistrationSession } from "../../src/oxide/oxideRegistration"
import { parseKeyMetadata } from "../../src/oxide/passkeyEnvelope"
import { recoverySecret, rotationRecoveryEntries } from "../../src/engine/recovery/accountRecovery"
import { credentialIdToMetadata } from "../../src/oxide/oxideWebAuthn"
import {
  assembleAccountRecords,
  backupPointerEntry,
  credentialListIds,
  decodeBackupPointer,
  decodeCredentialList,
  decodeRecordChunk,
  NOTICEBOARD_POSTS_PER_CALL,
  openRecoveryPayload,
  recoveryEntryToHex,
  RecoveryEntryKind,
  recoveryKey,
  type RecoveryEntry,
} from "@obsidion/sdk"
import {
  AMR,
  BACKUP,
  BACKUP_CREDENTIAL,
  CLAIM,
  CREDENTIAL_ID,
  DERIVATION,
  EARLIER_R1_GAS,
  ENV,
  FEE_TOKEN,
  HANDOVER,
  MSK,
  OTHER_SIPA,
  OWNER,
  R1KEY,
  RECORD,
  RECORD_DATA,
  REGISTRATION_SIPA,
  REGISTRY,
  RESOLVER,
  SIPA,
  TICKET_TERMS,
  passkeyFactsOf,
  recordAt,
  registrationStore,
  sessionDeps,
} from "./oxideRegistrationFakes"

// ── D2: payload encoding + consent ────────────────────────────────────────────

describe("registrationData encoding", () => {
  it("wraps the identity record with the routing and commits to their keccak256", () => {
    const data = encodeRegistrationData(RECORD)
    // recordData is `owner` + `nameHash` + the 4 static UserRecord words => 6.
    expect(RECORD_DATA).toHaveLength(2 + 2 * 32 * 6)
    // The intent is (bytes recordData, uint256 fee, bytes32 recipient, bytes32 namePortalRecipient):
    // 4 head words + a length word + payload.
    expect(data).toHaveLength(2 + 2 * (32 * 5 + 32 * 6))
    expect(registrationCommitment(RECORD)).toBe(keccak256(data))
  })

  it("round-trips through the contract's own decoder", () => {
    // The sweep decodes with these bytes; a client-side encoding that drifts from oxide's derives a
    // SIPA no relayer can sweep, so pin the codec against the decoder rather than a literal. The
    // decoder returns checksummed addresses.
    expect(decodeRegistrationIntentData(encodeRegistrationData(RECORD))).toEqual({
      ...RECORD,
      owner: getAddress(OWNER),
      record: { ...RECORD.record, resolverOperator: getAddress(RESOLVER) },
    })
  })

  it("changing the fee changes the commitment (a different SIPA address)", () => {
    expect(registrationCommitment({ ...RECORD, fee: 2n })).not.toBe(registrationCommitment(RECORD))
  })

  it("consentDigest binds the handover, the chain, the AccountMetadataRegistry and the settling SIPA", () => {
    const base = consentDigest(RECORD_DATA, HANDOVER, 31337, AMR, SIPA)
    expect(consentDigest(RECORD_DATA, `0x01${"cd".repeat(1713)}`, 31337, AMR, SIPA)).not.toBe(base)
    expect(consentDigest(RECORD_DATA, HANDOVER, 31338, AMR, SIPA)).not.toBe(base)
    expect(consentDigest(RECORD_DATA, HANDOVER, 31337, REGISTRY, SIPA)).not.toBe(base)
    // A second blessed clone carrying the same intent hash cannot spend this consent: the
    // SIPA checks the signature over a different digest and rejects it.
    expect(consentDigest(RECORD_DATA, HANDOVER, 31337, AMR, OTHER_SIPA)).not.toBe(base)
  })

  // A digest the SIPA does not check is unrecoverable at the worst moment: the sweep
  // reverts with the deposit already paid, and nothing before it can tell. Neither side is typed
  // against the other, so pin the preimage against the vendored Solidity itself.
  it("matches the preimage RegistrationSIPA._verifyConsent hashes at the oxide pin", () => {
    const solidity = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../l1-contracts/solidity/src/periphery/RegistrationSIPA.sol",
      ),
      "utf8",
    )
    const body = /function _verifyConsent\([\s\S]*?abi\.encode\(([\s\S]*?)\)\s*\)\s*;/.exec(
      solidity,
    )
    expect(body, "_verifyConsent not found in the vendored RegistrationSIPA").not.toBeNull()
    const args = body![1].split(",").map((a) => a.trim())
    expect(args).toEqual([
      "recordData",
      "keccak256(handover)",
      "block.chainid",
      "NAME_REGISTRY.accountMetadataRegistry()",
      "address(this)",
    ])
  })
})

// ── Session ─────────────────────────────────────────────────────────────────

describe("startOxideRegistrationSession", () => {
  it("short-circuits when the name is already registered to our account, closing its record", async () => {
    const { deps, l1, registrations, at } = sessionDeps()
    await startOxideRegistrationSession(deps)
    l1.readUserAddress.mockResolvedValue(OWNER)
    expect((await startOxideRegistrationSession(deps)).status).toBe("registered")
    expect((await at(SIPA))?.phase).toBe("confirmed")
    void registrations
  })

  it("reports taken when the name resolves to another account", async () => {
    const { deps, l1 } = sessionDeps()
    l1.readUserAddress.mockResolvedValue("0x00000000000000000000000000000000000000ff" as Address)
    const out = await startOxideRegistrationSession(deps)
    expect(out).toMatchObject({ status: "taken", reason: "registered" })
  })

  it("adopts a different name the account already holds when the record still points at our L2", async () => {
    const held = `0x${"99".repeat(32)}` as Hex
    const { deps, l1 } = sessionDeps({ resolveLocalTag: async () => "bob" })
    l1.readNameOf.mockResolvedValue(held)
    const out = await startOxideRegistrationSession(deps)
    expect(out).toMatchObject({
      status: "already_registered",
      name: "bob.zk.money",
      nameHash: held,
    })
    expect(l1.readUserRecord).toHaveBeenCalledWith(AMR, OWNER)
  })

  it("will not adopt a held name whose metadata record is absent", async () => {
    const { deps, l1 } = sessionDeps({ resolveLocalTag: async () => "bob" })
    l1.readNameOf.mockResolvedValue(`0x${"99".repeat(32)}` as Hex)
    l1.readUserRecord.mockResolvedValue(null as never)
    const out = await startOxideRegistrationSession(deps)
    expect(out).toMatchObject({ status: "already_registered", name: null })
  })

  it("closes the account's other open address as replaced, and keeps it", async () => {
    const { deps, registrations, at } = sessionDeps()
    await registrations.start({
      type: "started",
      record: { ...recordAt({ sipaAddress: OTHER_SIPA }) },
    })
    await registrations.apply(OTHER_SIPA, { type: "funded" })
    expect((await startOxideRegistrationSession(deps)).status).toBe("awaiting_deposit")
    expect(await at(OTHER_SIPA)).toMatchObject({
      phase: "replaced",
      fundedAt: expect.any(Number),
    })
    expect(await at(SIPA)).toMatchObject({ phase: "awaiting_deposit" })
    expect(await at(SIPA)).not.toHaveProperty("fundedAt")
  })

  it("re-enters an open address under the renewed terms, keeping its bookmarks", async () => {
    let deadline = 1
    const { deps, registrations, at } = sessionDeps({ termsOf: () => ({ deadline }) })
    await startOxideRegistrationSession(deps)
    await registrations.apply(SIPA, { type: "funded" })
    deadline = 2
    await startOxideRegistrationSession(deps)
    expect(await at(SIPA)).toMatchObject({ phase: "funded", terms: { deadline: 2 } })
  })

  it.each([
    [
      "the refund entry",
      { refundedEntry: { sipaAddress: OTHER_SIPA, recoveryTxHash: CLAIM.signature, amount: "5" } },
    ],
    [
      "the replaced address",
      { replaced: { sipaAddress: OTHER_SIPA, refunded: false, broadcastSpent: true } },
    ],
    ["the terms and route", { termsOf: () => ({ deadline: 9 }), route: "invite" }],
  ])("checkpoints %s with the record, before the consent read", async (_, over) => {
    const { deps, l1, at } = sessionDeps(over)
    l1.readAccountMetadataRegistry.mockRejectedValueOnce(new Error("rpc down"))
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
    await expect(startOxideRegistrationSession(deps)).rejects.toThrow("rpc down")
    const { termsOf, ...fields } = over as Record<string, unknown>
    expect(await at(SIPA)).toMatchObject({
      ...fields,
      ...(termsOf ? { terms: { deadline: 9 } } : {}),
    })
  })

  it("owes the broadcast in the write that creates a record whose route confirms the tag", async () => {
    const { deps, sipaDeposits } = sessionDeps({ route: "past_user" })
    await startOxideRegistrationSession(deps)
    expect((await sipaDeposits.get(SIPA))?.broadcast).toMatchObject({
      kind: "registration",
      source: { type: "registration", account: OWNER },
    })
  })

  it.each([
    ["a route the user still settles", { route: "random" }],
    [
      "a ticket signup",
      { route: "invite", termsOf: () => ({ deadline: 1, paylinkFunded: true, paylinkId: "l" }) },
    ],
    [
      "a spent rail",
      {
        route: "invite",
        replaced: { sipaAddress: OTHER_SIPA, refunded: true, broadcastSpent: true },
      },
    ],
  ])("owes nothing at the start for %s", async (_, over) => {
    const { deps, sipaDeposits } = sessionDeps(over)
    await startOxideRegistrationSession(deps)
    expect((await sipaDeposits.get(SIPA))?.broadcast).toBeUndefined()
  })

  it("owes no broadcast when the replaced address spent the account's one-shot rail", async () => {
    const replaced = { sipaAddress: OTHER_SIPA, refunded: true, broadcastSpent: true }
    const { deps, at } = sessionDeps({ replaced })
    const out = await startOxideRegistrationSession(deps)
    if (out.status !== "awaiting_deposit") throw new Error("unreachable")
    expect(out.broadcastOwed).toBe(false)
    expect(await at(SIPA)).toMatchObject({ broadcast: false, replaced })
  })

  it("signs the R1 install over the wallet's hash of the op built with the SIPA's limits", async () => {
    const { deps, l1 } = sessionDeps()
    const out = await startOxideRegistrationSession(deps)
    if (out.status !== "awaiting_deposit") throw new Error("unreachable")
    expect(l1.readR1InstallGas).toHaveBeenCalledWith(REGISTRATION_SIPA)
    const metadata = `0x${Buffer.from(CREDENTIAL_ID, "base64url").toString("hex")}` as Hex
    const op = buildR1InstallUserOp(OWNER, 0n, [{ key: R1KEY, metadata }], EARLIER_R1_GAS)
    expect(
      await recoverAddress({
        hash: computeUserOpHash(ENV.l1ChainId, ENV.entryPoint as Address, op),
        signature: out.payload.r1Install.signature,
      }),
    ).toBe(deriveBootstrapKey(MSK).address)
  })

  it("installs a backup passkey after the device passkey, in the one signed op", async () => {
    const { deps, at } = sessionDeps({ backup: BACKUP })
    const out = await startOxideRegistrationSession(deps)
    if (out.status !== "awaiting_deposit") throw new Error("unreachable")
    const { keys } = out.payload.r1Install
    expect(keys.map((k) => k.key)).toEqual([R1KEY, BACKUP.pubkey])
    const op = buildR1InstallUserOp(OWNER, 0n, keys, EARLIER_R1_GAS)
    expect(
      await recoverAddress({
        hash: computeUserOpHash(ENV.l1ChainId, ENV.entryPoint as Address, op),
        signature: out.payload.r1Install.signature,
      }),
    ).toBe(deriveBootstrapKey(MSK).address)
    expect((await at(SIPA))?.backup).toEqual(BACKUP)
  })

  it.each([
    [
      "keeps the saved backup when a re-entry comes without one",
      BACKUP,
      undefined,
      [R1KEY, BACKUP.pubkey],
    ],
    [
      "installs no backup the saved record lacks when a re-entry brings one",
      undefined,
      BACKUP,
      [R1KEY],
    ],
  ])("%s", async (_, first, again, installed) => {
    const { deps, at } = sessionDeps(first ? { backup: first } : {})
    await startOxideRegistrationSession(deps)
    Object.assign(deps, { backup: again })
    const out = await startOxideRegistrationSession(deps)
    if (out.status !== "awaiting_deposit") throw new Error("unreachable")
    expect(out.payload.r1Install.keys.map((k) => k.key)).toEqual(installed)
    expect((await at(SIPA))?.backup).toEqual(first)
  })

  it("refuses to re-enter a record from before #1643, which pins no passkey", async () => {
    const legacy = recordAt({ r1Key: undefined, credentialId: undefined })
    const { registrations, at } = registrationStore([legacy])
    const { deps } = sessionDeps({ registrations })
    await expect(startOxideRegistrationSession(deps)).rejects.toMatchObject({ code: "invariant" })
    expect(await at(SIPA)).not.toHaveProperty("r1Key")
  })

  it("installs the saved passkeys when the backup's session re-enters", async () => {
    const { deps } = sessionDeps({ backup: BACKUP })
    const first = await startOxideRegistrationSession(deps)
    if (first.status !== "awaiting_deposit") throw new Error("unreachable")
    Object.assign(deps, { r1Key: BACKUP.pubkey, credentialId: BACKUP_CREDENTIAL })
    const out = await startOxideRegistrationSession(deps)
    if (out.status !== "awaiting_deposit") throw new Error("unreachable")
    expect(out.payload.r1Install).toEqual(first.payload.r1Install)
  })

  it("starts no registration from the backup's session, before the claim", async () => {
    const seedSipaDeposit = vi.fn(async () => {})
    const { deps, at, signDomain } = sessionDeps({
      backup: BACKUP,
      r1Key: BACKUP.pubkey,
      credentialId: BACKUP_CREDENTIAL,
      seedSipaDeposit,
    })
    await expect(startOxideRegistrationSession(deps)).rejects.toMatchObject({
      code: "account.firstPasskeyRequired",
    })
    expect(signDomain).not.toHaveBeenCalled()
    expect(
      (deps as { deriveRegistrationSipa: () => unknown }).deriveRegistrationSipa,
    ).not.toHaveBeenCalled()
    expect(seedSipaDeposit).not.toHaveBeenCalled()
    expect(await at(SIPA)).toBeNull()
  })

  it("opens no other address from the backup's session when the fee moved, before the seed", async () => {
    const seedSipaDeposit = vi.fn(async () => {})
    const { deps, at } = sessionDeps({ backup: BACKUP, seedSipaDeposit })
    await startOxideRegistrationSession(deps)
    seedSipaDeposit.mockClear()
    Object.assign(deps, {
      r1Key: BACKUP.pubkey,
      credentialId: BACKUP_CREDENTIAL,
      deriveRegistrationSipa: vi.fn(async () => ({ ...DERIVATION, sipaAddress: OTHER_SIPA })),
    })
    await expect(startOxideRegistrationSession(deps)).rejects.toMatchObject({
      code: "account.firstPasskeyRequired",
    })
    expect(seedSipaDeposit).not.toHaveBeenCalled()
    expect(await at(OTHER_SIPA)).toBeNull()
  })

  it("installs the backup with the envelope a backup opens the wallet with", async () => {
    const { deps } = sessionDeps({ backup: BACKUP })
    const out = await startOxideRegistrationSession(deps)
    if (out.status !== "awaiting_deposit") throw new Error("unreachable")
    const backup = out.payload.r1Install.keys[1]!
    expect(parseKeyMetadata(backup.metadata)).toMatchObject({
      kind: "envelope-prefixed",
      envelope: hexToBytes(BACKUP.envelope),
      credentialId: Buffer.from(hexToBytes(BACKUP.credentialId)).toString("base64url"),
    })
  })

  it("writes what the sweep installs to the recovery entries, before it is swept", async () => {
    const prf = new Uint8Array(32).fill(9)
    const pointer = recoveryEntryToHex(
      await backupPointerEntry(prf, {
        account: OWNER,
        envelope: BACKUP.envelope,
        key: BACKUP.pubkey,
      }),
    )
    const { deps, at } = sessionDeps({
      nonDiscoverable: true,
      backup: { ...BACKUP, pointer, nonDiscoverable: true },
    })
    const out = await startOxideRegistrationSession(deps)
    if (out.status !== "awaiting_deposit") throw new Error("unreachable")
    const opened = async (kind: RecoveryEntryKind, secret: Uint8Array) => {
      const key = await recoveryKey(kind, secret)
      return out.payload.recovery
        .filter((entry: RecoveryEntry) => entry.tag.equals(key.tag))
        .map((entry: RecoveryEntry) => openRecoveryPayload(key, entry.payload)!)
    }
    const chunks = await opened(RecoveryEntryKind.AccountRecord, recoverySecret(MSK))
    expect(assembleAccountRecords(chunks.map((data) => decodeRecordChunk(data)!))).toEqual([
      expect.objectContaining({
        factory: getAddress(ENV.factory),
        rollupVersion: ENV.rollupVersion,
        tag: "alice",
        fee: 1n,
        salt: DERIVATION.sharedSecretSalt,
        keys: out.payload.r1Install.keys,
      }),
    ])
    const [opens] = await opened(RecoveryEntryKind.BackupPointer, prf)
    expect(decodeBackupPointer(opens!)).toEqual({
      account: getAddress(OWNER),
      envelope: BACKUP.envelope,
      key: BACKUP.pubkey,
    })
    const record = await at(SIPA)
    expect(record).toMatchObject({ nonDiscoverable: true, backup: { pointer } })
    const [listed] = await opened(
      RecoveryEntryKind.CredentialList,
      hexToBytes(record!.nameHash as Hex),
    )
    expect(decodeCredentialList(listed!)).toEqual([
      credentialIdToMetadata(CREDENTIAL_ID),
      BACKUP.credentialId,
    ])
  })

  it.each([
    [
      "a ticket's signed terms and the link that funds it",
      { ...TICKET_TERMS },
      {
        deadline: 9,
        signed: { minDeposit: 0n, reduced: true },
        paylink: { id: TICKET_TERMS.paylinkId, deposit: false },
      },
    ],
    [
      "only the deadline of terms that price another fee",
      { deadline: 9, fee: "2", minDeposit: "3" },
      { deadline: 9 },
    ],
  ])("writes %s to the account record", async (_, terms, recorded) => {
    const { deps } = sessionDeps({ termsOf: () => terms })
    const out = await startOxideRegistrationSession(deps)
    if (out.status !== "awaiting_deposit") throw new Error("unreachable")
    const key = await recoveryKey(RecoveryEntryKind.AccountRecord, recoverySecret(MSK))
    const chunks = out.payload.recovery
      .filter((entry: RecoveryEntry) => entry.tag.equals(key.tag))
      .map((entry: RecoveryEntry) => decodeRecordChunk(openRecoveryPayload(key, entry.payload)!)!)
    expect(assembleAccountRecords(chunks)).toEqual([
      expect.objectContaining({ fee: 1n, terms: recorded }),
    ])
  })

  it("writes where each passkey lives to the account record", async () => {
    const { deps } = sessionDeps({ backup: BACKUP, passkeyFacts: passkeyFactsOf })
    const out = await startOxideRegistrationSession(deps)
    if (out.status !== "awaiting_deposit") throw new Error("unreachable")
    const key = await recoveryKey(RecoveryEntryKind.AccountRecord, recoverySecret(MSK))
    const chunks = out.payload.recovery
      .filter((entry: RecoveryEntry) => entry.tag.equals(key.tag))
      .map((entry: RecoveryEntry) => decodeRecordChunk(openRecoveryPayload(key, entry.payload)!)!)
    expect(assembleAccountRecords(chunks)[0]?.keys.map((k) => k.facts)).toEqual([
      passkeyFactsOf(R1KEY),
      passkeyFactsOf(BACKUP.pubkey),
    ])
  })

  describe("with WebAuthn's longest credential id", () => {
    // WebAuthn's longest credential id on the non-discoverable passkey, and the longest a backup
    // may carry.
    const longId = Buffer.alloc(1023, 0xd7).toString("base64url")
    const backup = { ...BACKUP, credentialId: `0x${"c3".repeat(128)}` as Hex }
    const pointer = async () =>
      recoveryEntryToHex(
        await backupPointerEntry(new Uint8Array(32).fill(9), {
          account: OWNER,
          envelope: backup.envelope,
          key: backup.pubkey,
        }),
      )

    it("writes the sign-up's recovery entries in one post call", async () => {
      const { deps, at } = sessionDeps({
        credentialId: longId,
        nonDiscoverable: true,
        backup: { ...backup, pointer: await pointer(), nonDiscoverable: true },
        termsOf: () => ({ ...TICKET_TERMS, paylinkDeposit: true }),
        passkeyFacts: passkeyFactsOf,
      })
      const out = await startOxideRegistrationSession(deps)
      if (out.status !== "awaiting_deposit") throw new Error("unreachable")
      expect(out.payload.recovery.length).toBeLessThanOrEqual(NOTICEBOARD_POSTS_PER_CALL)
      const record = await recoveryKey(RecoveryEntryKind.AccountRecord, recoverySecret(MSK))
      const [written] = assembleAccountRecords(
        out.payload.recovery
          .filter((entry: RecoveryEntry) => entry.tag.equals(record.tag))
          .map(
            (entry: RecoveryEntry) =>
              decodeRecordChunk(openRecoveryPayload(record, entry.payload)!)!,
          ),
      )
      expect(written?.terms?.signed).toBeDefined()
      expect(written?.terms?.paylink).toEqual({ id: TICKET_TERMS.paylinkId, deposit: true })
      expect(written?.keys.every((key) => key.facts !== undefined)).toBe(true)
      const key = await recoveryKey(
        RecoveryEntryKind.CredentialList,
        hexToBytes((await at(SIPA))!.nameHash as Hex),
      )
      const listed = out.payload.recovery
        .filter((entry: RecoveryEntry) => entry.tag.equals(key.tag))
        .map((entry: RecoveryEntry) => openRecoveryPayload(key, entry.payload)!)
      expect(credentialListIds(listed)).toEqual([
        backup.credentialId,
        credentialIdToMetadata(longId),
      ])
    })

    it("writes a backup rotation's recovery entries in one post call", async () => {
      const { deps } = sessionDeps({ credentialId: longId, nonDiscoverable: true })
      const out = await startOxideRegistrationSession(deps)
      if (out.status !== "awaiting_deposit") throw new Error("unreachable")
      const entries = await rotationRecoveryEntries({
        masterSecret: MSK,
        record: {
          createdAt: 1_764_590_000_000,
          backup: {
            credentialId: Buffer.from(backup.credentialId.slice(2), "hex").toString("base64url"),
            pubkeyHex: "00",
            userHandle: "aGFuZGxl",
            prfSlot: 0 as never,
            securityKey: false,
            pointer: await pointer(),
            nonDiscoverable: true,
          },
        },
        rotation: {
          intent: { rollupVersion: ENV.rollupVersion } as never,
          nonce: 0n,
          expectedKeys: out.payload.r1Install.keys,
          add: backup,
        },
        env: { factory: ENV.factory, ensDomain: ENV.ensDomain },
        facts: passkeyFactsOf,
        tag: "alice",
      })
      expect(entries.length).toBeLessThanOrEqual(NOTICEBOARD_POSTS_PER_CALL)
    })
  })

  it("lists no credential id when every passkey's authenticator stores it", async () => {
    const { deps, at } = sessionDeps({ backup: BACKUP })
    const out = await startOxideRegistrationSession(deps)
    if (out.status !== "awaiting_deposit") throw new Error("unreachable")
    const record = await at(SIPA)
    const listKey = await recoveryKey(
      RecoveryEntryKind.CredentialList,
      hexToBytes(record!.nameHash as Hex),
    )
    expect(out.payload.recovery.some((entry) => entry.tag.equals(listKey.tag))).toBe(false)
    expect(out.payload.recovery.length).toBeGreaterThan(0)
  })

  it("derives the SIPA, claims, and returns the broadcast it owes without sending it", async () => {
    const { deps, at, signDomain } = sessionDeps()
    const out = await startOxideRegistrationSession(deps)
    if (out.status !== "awaiting_deposit") throw new Error("unreachable")
    expect(out).toMatchObject({ sipaAddress: SIPA, depositToken: FEE_TOKEN, broadcastOwed: true })
    expect(out.payload.registrationData).toBe(DERIVATION.registrationData)
    expect(out.payload.r1Install.keys).toMatchObject([{ key: R1KEY }])
    expect(signDomain).toHaveBeenCalledWith({ nameHash: expect.any(String), userAddress: OWNER })
    expect(await at(SIPA)).toMatchObject({
      phase: "awaiting_deposit",
      fee: "1",
      broadcast: false,
    })
  })

  it("writes no record and reports taken when the claim server refuses a reserved name", async () => {
    const { deps, at, signDomain } = sessionDeps()
    signDomain.mockRejectedValue(
      new WalletError("accountService.refused", "reserved", {
        data: { status: "409", reason: "name_reserved" },
      }),
    )
    const out = await startOxideRegistrationSession(deps)
    // The refusals lead different places, so which one it was survives the outcome.
    expect(out).toMatchObject({ status: "taken", reason: "reserved" })
    expect(await at(SIPA)).toBeNull()
  })

  it("distinguishes a blocked name from a reserved one", async () => {
    const { deps, signDomain } = sessionDeps()
    signDomain.mockRejectedValue(
      new WalletError("accountService.refused", "blocked", {
        data: { status: "403", reason: "name_blocked" },
      }),
    )
    expect(await startOxideRegistrationSession(deps)).toMatchObject({
      status: "taken",
      reason: "blocked",
    })
  })
})
