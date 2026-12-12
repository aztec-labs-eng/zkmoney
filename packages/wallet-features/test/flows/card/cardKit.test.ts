// @vitest-environment node
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { describe, expect, it } from "vitest"
import {
  CENT,
  PROOF_HEADER,
  verifyAccountProof,
  type AccountProof,
} from "@obsidion/front-core/headless"
import {
  openCardKit,
  type CardEnv,
  type CardRails,
  type CardSession,
} from "../../../src/flows/card/cardKit"

const MSK = new Fr(0x1234567890abcdefn)
const PARTIAL = new Fr(0xabcdn)
const ACCOUNT = AztecAddress.fromBigIntUnsafe(0x2an)
const VAULT = AztecAddress.fromBigIntUnsafe(0x2bn)
const TOKEN = AztecAddress.fromBigIntUnsafe(0x70n)
const NOW_MS = 1_800_000_000_000
const ready = <T>(value: T) => ({ ready: async () => value })

function fakeSession() {
  const sent: { to: string; amount: string; options: Record<string, unknown> }[] = []
  const refuels: unknown[] = []
  const sponsor = {
    fpcAddress: AztecAddress.fromBigIntUnsafe(5n),
    fpcArtifact: {},
    railId: 1,
    subscribe: false,
  }
  const account = {
    getAddress: () => ACCOUNT,
    getCompleteAddress: () => ({ partialAddress: PARTIAL }),
    makeSpendMetadataResolver: async () => "resolver",
  }
  const tokenService = {
    getTokenContract: async () => ({ address: TOKEN }),
    sendTokenSponsored: async (
      to: AztecAddress,
      amount: string,
      _s: unknown,
      options: Record<string, unknown>,
    ) => {
      sent.push({ to: to.toString(), amount, options })
      return { txHash: "0xfund" }
    },
  }
  const session = {
    wallet: ready({}),
    contractService: ready({}),
    account: ready(account),
    token: ready(tokenService),
    teeSigner: ready({ signer: true }),
    auth: { getSecretKey: async () => MSK },
    oweFpcRefuel: (target: unknown) => void refuels.push(target),
    page: {
      now: () => NOW_MS,
      platform: {},
      chain: { tokenImmutablesOf: () => ({ read: async () => ({ maxNoteAmount: 4242n }) }) },
      sponsors: { context: async () => sponsor },
    },
  } as unknown as CardSession
  return { session, sent, refuels, sponsor, account }
}

const env = (fetched: { url: string; headers: Record<string, string> }[]): CardEnv => ({
  endpoints: {
    cardApi: "http://api.test",
    cosigner: "http://cosigner.test",
    vaultManager: "http://vm.test",
  },
  network: {
    settlement: AztecAddress.fromBigIntUnsafe(1n),
    operator: AztecAddress.fromBigIntUnsafe(2n),
    cosignerRegistry: AztecAddress.fromBigIntUnsafe(3n),
    debitLimit: 1_000_000n * CENT,
  },
  fetch: async (url, init) => {
    fetched.push({ url, headers: init.headers })
    return { status: 200, text: async () => JSON.stringify({ cards: [], transactions: [] }) }
  },
  verifier: {
    verify: async () => ({ pass: true, age: 30, nationality: "GB", documentCountry: "GB" }),
  },
  providerPublicKey: "pem",
})

function fakeRails() {
  const seen: { deps?: unknown; signer?: unknown } = {}
  const rails: CardRails = {
    vaultCalls: (_wallet, signer, deps) => {
      seen.signer = signer
      seen.deps = deps
      return {} as ReturnType<CardRails["vaultCalls"]>
    },
  }
  return { rails, seen }
}

describe("the card kit", () => {
  it("builds the Vault calls from the session's TEE signer, account and token", async () => {
    const { session } = fakeSession()
    const { rails, seen } = fakeRails()
    await openCardKit(session, env([]), undefined, rails)
    expect(seen.signer).toEqual({ signer: true })
    expect(seen.deps).toMatchObject({ network: { token: TOKEN, debitLimit: 1_000_000n * CENT } })
  })

  it("signs each service call with an account proof that the server's verifier accepts", async () => {
    const { session } = fakeSession()
    const fetched: { url: string; headers: Record<string, string> }[] = []
    const kit = await openCardKit(session, env(fetched), undefined, fakeRails().rails)
    await kit.service.overview()
    const proof = JSON.parse(fetched[0]!.headers[PROOF_HEADER]!) as AccountProof
    const verdict = await verifyAccountProof(proof, BigInt(NOW_MS / 1000))
    expect(verdict.ok).toBe(true)
  })

  it("funds the Vault with the existing sponsored private transfer, in base units, once", async () => {
    const { session, sent, refuels } = fakeSession()
    // `fund` reads the Vault's address from the Vault calls, so the fake predicts it.
    const rails: CardRails = {
      vaultCalls: () =>
        ({
          predict: async () => ({ address: VAULT }),
        } as unknown as ReturnType<CardRails["vaultCalls"]>),
    }
    const kitWithVault = await openCardKit(session, env([]), undefined, rails)
    const result = await kitWithVault.flowsFor().fund(0, 25n)
    expect(result.txHash).toBe("0xfund")
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ to: VAULT.toString(), amount: String(25n * CENT) })
    expect(sent[0]!.options).toMatchObject({ useRawAmount: true })
    expect(refuels).toHaveLength(1)
  })
})
