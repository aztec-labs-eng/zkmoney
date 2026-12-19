import { expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { encodeArguments, FunctionType, type FunctionAbi } from "@aztec-labs/stdlib/abi"
import { secp256k1 } from "@noble/curves/secp256k1"
const { default: fixture } = await import("./fixtures/fast-withdrawal-v1.json", {
  with: { type: "json" },
})
import {
  cardFastWithdrawalBytes,
  cardRollupId,
  cardFastWithdrawalDigest,
  decodeCardFastWithdrawal,
  cardFastWithdrawalArgs,
  verifyCardFastWithdrawal,
  cardNativeKeyHash,
  cardWithdrawalDomainFields,
  assertCardWithdrawalAuthority,
  type CardWithdrawalAuthority,
} from "./fastWithdrawal.js"
const bytes = Buffer.from(fixture.bytes, "hex")
const withdrawal = () => decodeCardFastWithdrawal(bytes)
const key = {
  keyId: fixture.native.keyId,
  publicKeyX: Buffer.from(fixture.native.publicKeyX, "hex"),
  publicKeyY: Buffer.from(fixture.native.publicKeyY, "hex"),
}
const signature = Buffer.from(fixture.native.signature, "hex")

it("matches the shared protocol bytes and Noir digest vector", () => {
  const w = withdrawal()
  expect(Buffer.from(cardFastWithdrawalBytes(w)).toString("hex")).toBe(fixture.bytes)
  expect(Buffer.from(cardFastWithdrawalDigest(w)).toString("hex")).toBe(fixture.digest)
  expect(w.amount).toBe(1n)
  expect(w.controllerEpoch).toBe(0n)
  expect(w.actionNonce).toBe(0n)
  expect(w.expiresAt).toBe(9n)
})

it.each([0n, -1n, 1n << 128n])("rejects an invalid monetary amount %s", (amount) => {
  expect(() => cardFastWithdrawalBytes({ ...withdrawal(), amount })).toThrow()
})
it.each([-1n, 1n << 64n])("rejects overflow or negative uint64 authority fields %s", (value) => {
  for (const field of ["actionNonce", "controllerEpoch", "expiresAt"])
    expect(() => cardFastWithdrawalBytes({ ...withdrawal(), [field]: value })).toThrow()
})

it("rejects wrong length, purpose, version, noncanonical fields and empty addresses", () => {
  expect(() => decodeCardFastWithdrawal(bytes.subarray(1))).toThrow()
  const purpose = Buffer.from(bytes)
  purpose[0] = purpose[0]! ^ 1
  expect(() => decodeCardFastWithdrawal(purpose)).toThrow()
  const version = Buffer.from(bytes)
  version[32] = 2
  expect(() => decodeCardFastWithdrawal(version)).toThrow()
  const noncanonical = Buffer.from(bytes)
  noncanonical.fill(255, 33, 65)
  expect(() => decodeCardFastWithdrawal(noncanonical)).toThrow()
  expect(() => cardFastWithdrawalBytes({ ...withdrawal(), recipient: AztecAddress.ZERO })).toThrow()
})

it("accepts the native signature fixture and rejects wrong key, amount and high-S malleability", () => {
  expect(() => verifyCardFastWithdrawal(withdrawal(), key, signature)).not.toThrow()
  expect(() => verifyCardFastWithdrawal({ ...withdrawal(), amount: 2n }, key, signature)).toThrow()
  const other = secp256k1.getPublicKey(new Uint8Array(32).fill(8), false)
  expect(() =>
    verifyCardFastWithdrawal(
      withdrawal(),
      { ...key, publicKeyX: other.slice(1, 33), publicKeyY: other.slice(33) },
      signature,
    ),
  ).toThrow()
  const high = Buffer.concat([
    signature.subarray(0, 32),
    Buffer.from(
      (secp256k1.CURVE.n - BigInt(`0x${signature.subarray(32).toString("hex")}`))
        .toString(16)
        .padStart(64, "0"),
      "hex",
    ),
  ])
  expect(() => verifyCardFastWithdrawal(withdrawal(), key, high)).toThrow()
  expect(() => verifyCardFastWithdrawal(withdrawal(), { ...key, keyId: 0 }, signature)).toThrow()
})

it("encodes the wrapper structs against the processed contract ABI", () => {
  const w = { ...withdrawal(), controllerEpoch: 11n, actionNonce: 22n, amount: 33n, expiresAt: 44n }
  const distinctSignature = secp256k1
    .sign(cardFastWithdrawalDigest(w), Buffer.from(fixture.native.seedTestOnly, "hex"))
    .toCompactRawBytes()
  const args = cardFastWithdrawalArgs(w, key, distinctSignature)
  const abi: FunctionAbi = {
    name: "withdraw_fast",
    functionType: FunctionType.PRIVATE,
    isOnlySelf: false,
    errorTypes: {},
    isInitializer: false,
    isStatic: false,
    parameters: fixture.parameters as FunctionAbi["parameters"],
    returnTypes: [],
  }
  const fields = encodeArguments(abi, [...args])
  expect(fixture.parameters.map((p) => p.name)).toEqual(["w", "signature"])
  expect(fields.length).toBe(1 + 1 + 32 + 32 + 1 + 1 + 1 + 1 + 1 + 1 + 1 + 1 + 1 + 1 + 32 + 32 + 64)
  expect(fields.slice(70, 76).map((field) => field.toBigInt())).toEqual([
    11n,
    22n,
    33n,
    1n,
    44n,
    BigInt(key.keyId),
  ])
  expect(fields.at(-1)?.toBigInt()).toBe(BigInt(distinctSignature.at(-1)!))
  expect(args[0].controller_epoch).toBe(w.controllerEpoch)
  expect(args[0].action_nonce).toBe(w.actionNonce)
  expect(args[1].key_id).toBe(BigInt(key.keyId))
})

const authority = (): CardWithdrawalAuthority => ({
  registry: {
    domain: cardWithdrawalDomainFields(withdrawal().domain),
    programConfigHash: new Fr(3),
    profile: 1n,
    protocolVersion: new Fr(6),
    key: [...cardNativeKeyHash(key), 1n, 3n, 0n, 10n, 0n],
  },
  expectedProgramConfigHash: new Fr(3),
  expectedProtocolVersion: new Fr(6),
  blockTime: 5n,
  control: { cardholder: withdrawal().cardholder, epoch: 0n, nonce: 0n },
})
it("checks the committed program, exact native key, validity and current controller nonce", () => {
  expect(() => assertCardWithdrawalAuthority(withdrawal(), key, authority())).not.toThrow()
  const changes: Array<(a: CardWithdrawalAuthority) => void> = [
    (a) => {
      a.registry.domain = [2n, ...a.registry.domain.slice(1)]
    },
    (a) => {
      a.registry.programConfigHash = new Fr(4)
    },
    (a) => {
      a.registry.protocolVersion = new Fr(7)
    },
    (a) => {
      a.registry.profile = 2n
    },
    (a) => {
      a.registry.key = [...a.registry.key.slice(0, 6), 1n]
    },
    (a) => {
      a.registry.key = [0n, ...a.registry.key.slice(1)]
    },
    (a) => {
      a.blockTime = 10n
    },
    (a) => {
      a.control.nonce = 1n
    },
    (a) => {
      a.control.epoch = 1n
    },
    (a) => {
      a.control.cardholder = AztecAddress.fromNumberUnsafe(2)
    },
  ]
  for (const change of changes) {
    const a = authority()
    change(a)
    expect(() => assertCardWithdrawalAuthority(withdrawal(), key, a)).toThrow()
  }
  expect(() =>
    assertCardWithdrawalAuthority(
      { ...withdrawal(), recipient: AztecAddress.fromNumberUnsafe(2) },
      key,
      authority(),
    ),
  ).toThrow()
})

it("binds the explicit L1 chain, Rollup address and version to the shared identity vector", () => {
  const v = fixture.rollupIdentity
  expect(
    Buffer.from(
      cardRollupId(BigInt(v.chainId), EthAddress.fromString(v.address), new Fr(BigInt(v.version))),
    ).toString("hex"),
  ).toBe(v.digest)
  expect(
    Buffer.from(cardRollupId(2n, EthAddress.fromString(v.address), new Fr(1))).toString("hex"),
  ).not.toBe(v.digest)
  expect(() => cardRollupId(1n, EthAddress.ZERO, new Fr(1))).toThrow("card_withdrawal_empty_rollup")
})
