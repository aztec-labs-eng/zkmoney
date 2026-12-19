import { expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveCardAuth } from "@obsidion/sdk/card"
import {
  cardBase64,
  WalletError,
  type AccountPasskey,
  type CardAuthChallenge,
  type CardChallengeInput,
  type CardSession,
} from "@obsidion/front-core/headless"
import { connectCard } from "../../src/flows/card/connectCard"

function fixture() {
  const proof: Awaited<ReturnType<AccountPasskey["sign"]>> = {
    r: `0x${"1".repeat(64)}`,
    s: `0x${"2".repeat(64)}`,
    authenticatorData: `0x${"0".repeat(74)}`,
    clientDataJSON: "{}",
    challengeIndex: 0n,
    typeIndex: 0n,
  }
  const passkey: AccountPasskey = {
    key: { qx: `0x${"1".repeat(64)}`, qy: `0x${"2".repeat(64)}` },
    sign: vi.fn(async () => proof),
  }
  const metadata: CardSession = {
    token: "test",
    expiresIn: 900,
    holderId: "holder",
    authVersion: "7",
    generationId: "generation",
    generation: "2",
    profile: "rotated_v2",
  }
  const salt = new Uint8Array(32).fill(8)
  const gateway = {
    challenge: vi.fn(async (input: CardChallengeInput) => ({
      challenge: {
        ...input,
        version: 1 as const,
        audience: "wallet",
        chain: "31337",
        nonce: "test",
        expires: "200",
      },
      signature: "fake-server-fixture",
    })),
    authority: vi.fn(async () => ({
      status: "bound" as const,
      holderId: metadata.holderId,
      authVersion: metadata.authVersion,
      generationId: metadata.generationId,
      generation: metadata.generation,
      profile: "rotated_v2" as const,
    })),
    recoverSalt: vi.fn(async () => ({ salt: cardBase64(salt) })),
    session: vi.fn(async (_challenge: CardAuthChallenge) => metadata),
  }
  return {
    passkey,
    metadata,
    salt,
    gateway,
    input: {
      program: "program",
      account: cardBase64(new Uint8Array(20)),
      masterSecret: new Fr(42),
      passkey,
    },
  }
}
it("never logs in with an initial key when current-generation salt recovery fails", async () => {
  const f = fixture()
  f.gateway.recoverSalt.mockRejectedValueOnce(new WalletError("card.requestFailed"))
  await expect(connectCard(f.gateway, f.input)).rejects.toMatchObject({
    code: "card.requestFailed",
  })
  expect(f.gateway.session).not.toHaveBeenCalled()
  expect(
    f.gateway.challenge.mock.calls.map(([input]) => [input.purpose, input.generation]),
  ).toEqual([
    ["recover", "0"],
    ["recover", "7"],
  ])
})
it("uses the discovered auth version and recovered rotated key for login", async () => {
  const f = fixture()
  const expected = deriveCardAuth(f.input.masterSecret, { profile: "rotated_v2", salt: f.salt })
  const connected = await connectCard(f.gateway, f.input)
  try {
    expect(connected.signer.publicKey).toEqual(expected.publicKey)
    expect(f.gateway.session.mock.calls[0]?.[0]).toMatchObject({
      purpose: "session",
      generation: "7",
      key: cardBase64(expected.publicKey),
    })
    expect(f.passkey.sign).toHaveBeenCalledTimes(2)
  } finally {
    connected.signer.destroy()
    expected.destroy()
  }
})
