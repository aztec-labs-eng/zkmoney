import { describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { EntryPointAbi } from "@obsidion/l1-contracts/artifacts.js"
import { CANONICAL_ENTRY_POINT_V08, computeUserOpHash } from "@obsidion/l1-contracts/entrypoint.js"
import {
  encodeExecuteBatch,
  encodeR1UserOpSignature,
  type WebAuthnAuthArg,
} from "@obsidion/l1-contracts/account.js"
import {
  encodeSetUserRecord,
  type UserRecordArg,
} from "@obsidion/l1-contracts/account_metadata_registry.js"
import { recordUpdateCalls } from "@obsidion/app-client/record_update.js"
import { decodeFunctionData, zeroHash, type Address, type Hex, type PublicClient } from "viem"
import {
  checkRecordUpdate,
  prepareRecordUpdate,
  restoreRecordUpdate,
  serializeRecordUpdate,
  StalePlanError,
  type MetadataDestination,
  type PreparedRecordUpdate,
} from "../../../src/services/migration/metadataMigration.js"

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address
const field = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex
const destination: MetadataDestination = {
  chainId: 31337n,
  rollupVersion: 5n,
  nameRegistry: addr(1),
  metadataRegistry: addr(2),
  controller: addr(3),
  generation: { addPasskeySIPAFactory: addr(4) },
  forwardingTable: addr(20),
  portal: addr(5),
  namePortal: addr(7),
  token: addr(17),
}
const owner = addr(11)
/** The profile's attestation recipient, which is not the FPC's address. */
const namePortalRecipient = AztecAddress.fromBigIntUnsafe(14n)
const record: UserRecordArg = {
  l2Address: field(12),
  rollupVersion: 5n,
  publicKey: { x: 21n, y: 22n },
  resolverOperator: addr(13),
}
const passkey = { qx: field(31), qy: field(32) }
const assertion: WebAuthnAuthArg = {
  r: field(41),
  s: field(42),
  challengeIndex: 23n,
  typeIndex: 1n,
  authenticatorData: "0x05",
  clientDataJSON: '{"type":"webauthn.get"}',
}

type Signed = Omit<PreparedRecordUpdate, "call">

function fixture() {
  const state = { registry: destination.metadataRegistry, hash: zeroHash as Hex, nonce: 3n }
  const readContract = vi.fn(async ({ functionName }: { functionName: string }) => {
    switch (functionName) {
      case "NAME_REGISTRY":
        return destination.nameRegistry
      case "accountMetadataRegistry":
        return state.registry
      case "registrationController":
        return destination.controller
      case "nameOf":
        return field(9)
      case "metadataStateHash":
        return state.hash
      case "getAuthKeys":
        return [
          { key: { qx: field(33), qy: field(34) }, metadata: "0x" },
          { key: passkey, metadata: "0x" },
        ]
      case "getNonce":
        return state.nonce
      default:
        throw new Error(`Unexpected read: ${functionName}`)
    }
  })
  const call = vi.fn(async () => ({ data: "0x" as Hex }))
  const client = {
    chain: { id: 31337 },
    getChainId: async () => 31337,
    readContract,
    call,
  } as unknown as PublicClient
  const sign = vi.fn<(userOpHash: Hex, expectedStateHash: Hex) => Promise<WebAuthnAuthArg>>(
    async () => assertion,
  )
  const context = { client, destination, owner, record, namePortalRecipient }
  const prepare = (overrides: Partial<typeof context> = {}) =>
    prepareRecordUpdate({ ...context, ...overrides, passkey, sign })
  const signed = async (): Promise<Signed> => {
    const rest: Partial<PreparedRecordUpdate> = { ...(await prepare()) }
    delete rest.call
    return rest as Signed
  }
  return { state, call, sign, client, context, prepare, signed }
}

describe("preparing a record update", () => {
  it.each([zeroHash, field(99)])(
    "signs a zero-fee update over destination state %s",
    async (hash) => {
      const f = fixture()
      f.state.hash = hash
      const prepared = await f.prepare()
      const { update } = prepared
      expect(update.userOpHash).toBe(
        computeUserOpHash(Number(destination.chainId), CANONICAL_ENTRY_POINT_V08, update.userOp),
      )
      expect(f.sign).toHaveBeenCalledWith(update.userOpHash, hash)
      expect(prepared).toMatchObject({ expectedStateHash: hash, assertion })
      expect(update).toMatchObject({
        owner,
        nameRegistry: destination.nameRegistry,
        metadataRegistry: destination.metadataRegistry,
        namePortal: destination.namePortal,
        rollupVersion: 5n,
        record,
        keyIndex: 1n,
      })
      expect(update.userOp).toMatchObject({
        sender: owner,
        nonce: 3n,
        initCode: "0x",
        paymasterAndData: "0x",
        preVerificationGas: 0n,
        gasFees: field(0),
      })
    },
  )

  it("returns the EntryPoint call a relayer runs: the signed update, alone", async () => {
    const { update, call } = await fixture().prepare()
    expect(call.to).toBe(CANONICAL_ENTRY_POINT_V08)
    expect(decodeFunctionData({ abi: EntryPointAbi, data: call.data })).toEqual({
      functionName: "handleOps",
      args: [
        [{ ...update.userOp, signature: encodeR1UserOpSignature(update.keyIndex, assertion) }],
        owner,
      ],
    })
  })

  it("notifies the profile's attestation recipient of the name", async () => {
    const { update } = await fixture().prepare()
    expect(BigInt(update.namePortalRecipient)).toBe(namePortalRecipient.toBigInt())
    expect(update.userOp.callData).toBe(
      encodeExecuteBatch(
        recordUpdateCalls({
          owner,
          metadataRegistry: destination.metadataRegistry,
          writeData: update.write.data,
          namePortal: destination.namePortal,
          namePortalRecipient: namePortalRecipient.toString(),
          rollupVersion: destination.rollupVersion,
        }),
      ),
    )
  })

  it("refuses a record for another rollup before signing", async () => {
    const f = fixture()
    await expect(f.prepare({ record: { ...record, rollupVersion: 6n } })).rejects.toThrow(
      "disagree",
    )
    expect(f.sign).not.toHaveBeenCalled()
  })

  it("is stale when the registry changes during the signing ceremony", async () => {
    const f = fixture()
    f.sign.mockImplementationOnce(async () => {
      f.state.registry = addr(90)
      return assertion
    })
    await expect(f.prepare()).rejects.toBeInstanceOf(StalePlanError)
  })

  it("refuses a signed update that no longer runs", async () => {
    const f = fixture()
    f.call.mockRejectedValue(new Error("execution reverted"))
    await expect(f.prepare()).rejects.toThrow("account call reverts")
  })
})

describe("checking a signed update before publication", () => {
  it("rebuilds the same call while nothing changed", async () => {
    const f = fixture()
    const { call, ...signed } = await f.prepare()
    expect(await checkRecordUpdate(f.client, destination, signed)).toEqual({ ...signed, call })
  })

  it("is stale once the record changed, though the nonce did not", async () => {
    const f = fixture()
    const signed = await f.signed()
    f.state.hash = field(98)
    const check = checkRecordUpdate(f.client, destination, signed)
    await expect(check).rejects.toBeInstanceOf(StalePlanError)
    await expect(check).rejects.toThrow("record changed")
  })

  it("is stale once the account used the update's nonce", async () => {
    const f = fixture()
    const signed = await f.signed()
    f.state.nonce = 4n
    const check = checkRecordUpdate(f.client, destination, signed)
    await expect(check).rejects.toBeInstanceOf(StalePlanError)
    await expect(check).rejects.toThrow("another operation")
  })
})

describe("a saved record update", () => {
  it("round-trips through its serialized form", async () => {
    const f = fixture()
    const signed = await f.signed()
    expect(await restoreRecordUpdate(serializeRecordUpdate(signed), f.context)).toEqual(signed)
  })

  const other = { ...record, resolverOperator: addr(90) }
  it.each<[string, (s: Signed) => void]>([
    ["owner", (s) => void (s.update.owner = addr(90))],
    ["sender", (s) => void (s.update.userOp.sender = addr(90))],
    ["name registry", (s) => void (s.update.nameRegistry = addr(90))],
    ["metadata registry", (s) => void (s.update.metadataRegistry = addr(90))],
    ["name portal", (s) => void (s.update.namePortal = addr(90))],
    ["attestation recipient", (s) => void (s.update.namePortalRecipient = field(90))],
    ["rollup version", (s) => void (s.update.rollupVersion = 6n)],
    ["record", (s) => void (s.update.record = other)],
    ["write data", (s) => void (s.update.write.data = encodeSetUserRecord(owner, other))],
    ["write state hash", (s) => void (s.update.write.stateHash = field(90))],
    ["gas fees", (s) => void (s.update.userOp.gasFees = field(1))],
    ["pre-verification gas", (s) => void (s.update.userOp.preVerificationGas = 1n)],
    ["paymaster", (s) => void (s.update.userOp.paymasterAndData = addr(90))],
    ["initCode", (s) => void (s.update.userOp.initCode = addr(90))],
    [
      "callData",
      (s) =>
        void (s.update.userOp.callData = encodeExecuteBatch(
          recordUpdateCalls({
            owner,
            metadataRegistry: destination.metadataRegistry,
            writeData: s.update.write.data,
            namePortal: destination.namePortal,
            namePortalRecipient: field(90),
            rollupVersion: destination.rollupVersion,
          }),
        )),
    ],
  ])("is stale with a substituted %s", async (_, substitute) => {
    const f = fixture()
    const signed = structuredClone(await f.signed())
    substitute(signed)
    const restore = restoreRecordUpdate(serializeRecordUpdate(signed), f.context)
    await expect(restore).rejects.toBeInstanceOf(StalePlanError)
    await expect(restore).rejects.toThrow("does not match the destination")
  })

  it("is stale when its hash is not its operation's", async () => {
    const f = fixture()
    const signed = await f.signed()
    signed.update.userOpHash = field(95)
    const restore = restoreRecordUpdate(serializeRecordUpdate(signed), f.context)
    await expect(restore).rejects.toBeInstanceOf(StalePlanError)
    await expect(restore).rejects.toThrow("does not match its hash")
  })
})
