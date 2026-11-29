// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createRegistrationSipaDeriver,
  NO_NAME_PORTAL_RECIPIENT,
  oxideEnvFromTuple,
} from "../../../src/oxide/oxideRegistrationDeps"
import { registrationBroadcastSeen } from "../../../src/engine/registration/registrationResume"

const TUPLE = {
  rollupVersion: "3",
  registry: "0x0000000000000000000000000000000000000001",
  ensDomain: "oxidestaging.eth",
  token: "0x0000000000000000000000000000000000000004",
  l2Token: `0x${"0a".repeat(32)}`,
  portal: "0x0000000000000000000000000000000000000012",
  sipaFactory: "0x0000000000000000000000000000000000000013",
  forwardingTable: "0x0000000000000000000000000000000000000014",
  sipaRecoveryProtocol: "account",
} as unknown as OxideEnvTuple

const derive = createRegistrationSipaDeriver({
  // The SIPA factory answers one registration implementation.
  publicClient: { readContract: async () => "0x00000000000000000000000000000000000000b2" } as never,
  env: oxideEnvFromTuple(TUPLE, {
    resolverOperator: "0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871",
    l1ChainId: 1,
    accountFactory: "0x0000000000000000000000000000000000000002",
    namePortalRecipient: NO_NAME_PORTAL_RECIPIENT,
  }),
  tuple: TUPLE,
  predict: {
    legacy: async () => "0x00000000000000000000000000000000000000a1",
    // A CREATE2 address is a function of the committed intent, so the fake answers one per intent.
    sipa: async (_client: unknown, _factory: unknown, _impl: unknown, intentHash: Hex) =>
      `0x${intentHash.slice(-40)}` as Address,
  } as never,
})

const OWNER = "0x00000000000000000000000000000000000000c3" as Address
const L2_ADDRESS = `0x${"0e".repeat(32)}` as const
const atFee = (fee: bigint) =>
  derive({
    owner: OWNER,
    nameHash: `0x${"0d".repeat(32)}`,
    l2Address: L2_ADDRESS,
    fee,
    beneficiary: "0x00000000000000000000000000000000000000f4",
    masterSecret: new Fr(7n),
  })

describe("registrationBroadcastSeen", () => {
  /** The account's PXE holds the `SIPA` event of `published` alone; is `asked`'s broadcast seen? */
  const seenFor = async (
    asked: Awaited<ReturnType<typeof atFee>>,
    published: Awaited<ReturnType<typeof atFee>>,
  ) => {
    const hash = BigInt(published.origin.intentHash)
    const wallet = {
      // The PXE stores the event's fields as the token contract emits them.
      getPrivateEvents: async () => [
        {
          event: {
            shared_secret_salt: Fr.fromHexString(published.sharedSecretSalt).toBigInt(),
            resweepable: false,
            intent_hash_hi: hash >> 128n,
            intent_hash_lo: hash & ((1n << 128n) - 1n),
          },
        },
      ],
    }
    const deposits = {
      get: async (address: string) =>
        address.toLowerCase() === asked.sipaAddress.toLowerCase()
          ? { messageSecret: asked.sharedSecretSalt, origin: asked.origin }
          : undefined,
    }
    return registrationBroadcastSeen(
      deposits as never,
      { sipaAddress: asked.sipaAddress, l2Address: L2_ADDRESS, account: OWNER } as never,
      { chain: { oxideTuple: { read: async () => TUPLE } } } as never,
      wallet as never,
    )
  }

  it("does not take a sibling address's broadcast for this address's", async () => {
    // One name at two fees: the address a replaced registration published, and its replacement.
    const published = await atFee(5n * 10n ** 18n)
    const replacement = await atFee(4n * 10n ** 18n)
    expect(replacement.sipaAddress).not.toBe(published.sipaAddress)
    expect(replacement.sharedSecretSalt).toBe(published.sharedSecretSalt)

    expect(await seenFor(replacement, published)).toBe(false)
  })

  it("sees the address's own broadcast", async () => {
    const published = await atFee(5n * 10n ** 18n)

    expect(await seenFor(published, published)).toBe(true)
  })
})
