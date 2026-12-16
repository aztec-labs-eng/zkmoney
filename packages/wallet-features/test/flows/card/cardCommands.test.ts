import { describe, expect, it } from "vitest"
import {
  createOperations,
  RECOVERY_WINDOW_SECONDS,
  createProver,
  deriveRecoveryKey,
  memoryBackend,
  openDatabase,
  recoveryKeyArg,
  signRecovery,
  type CardRow,
  type Shortfall,
} from "@obsidion/front-core/headless"
import { cardCommands, withdrawChunks } from "../../../src/flows/card/cardCommands"
import type { CardFeature } from "../../../src/flows/card/openCard"

const NOW_MS = 1_700_000_000_000
const CHAIN_SECONDS = NOW_MS / 1000
const MSK = Uint8Array.from({ length: 32 }, (_, i) => i)
const T = 10n ** 18n
const VAULT = "0xaaa1"
const NEXT_VAULT = "0xbbb1"
const OLD = "c-old"
const NEW = "c-new"
const REFRESH = { cardholder: "cardholder", cards: "cards" } as const
const NEW_HOLDER = `0x${"1".repeat(64)}`

/** The calls the world records. */
const CALL = {
  announce: "api.announce",
  cosignAdd: "api.cosignAdd",
  cosignWithdraw: "api.cosignWithdraw",
  register: "api.register",
  replace: "api.replace",
  fraud: "api.fraud",
  createAndFund: "vault.createAndFund",
  addCardCosigned: "vault.addCardCosigned",
  withdraw: "vault.withdraw",
  publish: "vault.publishInstance",
} as const

const card = (id: string, cardHash: bigint): CardRow => ({
  id,
  last4: id.slice(-4),
  status: "active",
  userLock: false,
  providerLock: "none",
  systemLock: false,
  vault: VAULT,
  cardHash,
  issuedAt: 1,
  activeFrom: undefined,
  retiredFrom: undefined,
  replacedBy: undefined,
})

/** The calls, in order, that the commands made to the Card API and the Vault. */
function world(
  opts: { maxNote?: bigint; cosignHash?: (card: string) => bigint; published?: boolean } = {},
) {
  const log: unknown[][] = []
  const sent: unknown[] = []
  const refreshed: string[] = []
  const entry = (name: string) => ({ refresh: () => void refreshed.push(name) })
  const api = {
    apply: async () => undefined,
    announceVault: async (vault: string, index: number) =>
      void log.push([CALL.announce, vault, index]),
    issue: async () => card(NEW, 7n),
    replace: async (id: string) => {
      log.push([CALL.replace, id])
      return card(NEW, 7n)
    },
    cosignAddCard: async (id: string, _vault: string, retire?: bigint) => {
      log.push([CALL.cosignAdd, id, retire])
      const hash = opts.cosignHash?.(id) ?? (id === NEW ? 7n : 5n)
      return {
        cardHash: hash,
        retire: retire ?? 0n,
        nonce: 1n,
        expiry: BigInt(NOW_MS / 1000 + 600),
        keySlot: 1,
        sig: new Uint8Array(64),
      }
    },
    cosignWithdraw: async (_vault: string, amount: bigint) => {
      log.push([CALL.cosignWithdraw, amount])
      return {
        amount,
        nonce: 2n,
        expiry: BigInt(NOW_MS / 1000 + 600),
        keySlot: 1,
        sig: new Uint8Array(64),
      }
    },
    registerVault: async (vault: string, body: { vaultSecret: string; keep: boolean }) =>
      void log.push([CALL.register, vault, body.vaultSecret, body.keep]),
    reportFraud: async (id: string) => void log.push([CALL.fraud, id]),
  }
  const send =
    (name: string) =>
    async (...args: unknown[]) => {
      log.push([name])
      sent.push(args)
      return {
        txHash: Promise.resolve(`0x${"ab".repeat(32)}`),
        txPromise: Promise.resolve({ txHash: `0x${"ab".repeat(32)}`, receipt: {} }),
      }
    }
  const service = {
    register: async () => undefined,
    isPublished: async () => opts.published ?? true,
    publishInstance: send(CALL.publish),
    maxNoteAmount: async () => opts.maxNote,
    createAndFund: send(CALL.createAndFund),
    addCardCosigned: send(CALL.addCardCosigned),
    withdraw: send(CALL.withdraw),
    repay: send("vault.repay"),
    setCardholder: send("vault.setCardholder"),
    recover: send("vault.recover"),
  }
  const now = () => NOW_MS
  const feature = {
    session: {
      api: () => api,
      bind: async () => undefined,
      application: entry("application"),
      cards: entry(REFRESH.cards),
      vaults: {
        ...entry("vaults"),
        read: async () => [{ index: 0, address: VAULT, vault: { index: 0, address: VAULT } }],
      },
      summary: () => entry("summary"),
      shortfalls: () => entry("shortfalls"),
    },
    vaults: {
      open: async () => ({
        service,
        handle: async (index: number) => ({
          index,
          address: {
            toString: () => (index === 0 ? VAULT : `0xbbb${index}`),
            toBigInt: () => BigInt(index + 1),
          },
          secret: { toString: () => `0xsecret${index}` },
          instance: { salt: 3n },
        }),
      }),
    },
    cardholder: () => entry(REFRESH.cardholder),
    host: {
      account: {
        ready: async () => ({
          getAddress: () => ({ toString: () => "0xuser", toBigInt: () => 0xa11cen }),
          makeSpendMetadataResolver: () => undefined,
          makeDepositSpendMetadataResolver: () => undefined,
        }),
      },
      assetsWanted: { set: () => undefined },
      chainSeconds: async () => CHAIN_SECONDS,
      auth: { sessionKeys: async () => ({ secretKey: { toBuffer: () => Buffer.from(MSK) } }) },
      operations: createOperations({ db: openDatabase(memoryBackend()), now }),
      page: {
        now,
        prover: createProver({ now }),
        platform: { passkey: { isCancelled: () => false } },
      },
    },
  }
  return {
    log,
    sent,
    refreshed,
    commands: cardCommands(feature as unknown as CardFeature),
    feature,
  }
}

describe("withdraw chunks", () => {
  it("splits an amount into token notes, the last one smaller", () => {
    expect(withdrawChunks(250n, 100n)).toEqual([100n, 100n, 50n])
    expect(withdrawChunks(100n, 100n)).toEqual([100n])
  })

  it("keeps one chunk when the note size is unknown, and none for zero", () => {
    expect(withdrawChunks(5n, undefined)).toEqual([5n])
    expect(withdrawChunks(0n, 100n)).toEqual([])
  })
})

describe("create the Vault", () => {
  it("sends the Vault of the next index, then tells the Card System", async () => {
    const { commands, log, sent } = world()
    const { vault } = await commands.createVault({ amount: 50n * T, perTxn: 1n, perDay: 2n })
    expect(vault).toBe(NEXT_VAULT)
    expect(log).toEqual([[CALL.createAndFund], [CALL.announce, NEXT_VAULT, 1]])
    const [handle, setup, amount] = sent[0] as [
      { index: number },
      { cardholder: unknown; recovery: unknown },
      bigint,
    ]
    expect(handle.index).toBe(1)
    expect(String(setup.cardholder)).toBe("0xuser")
    expect(amount).toBe(50n * T)
    expect(setup.recovery).toEqual(recoveryKeyArg(deriveRecoveryKey(MSK)))
  })
})

describe("add a card", () => {
  it("sends the co-signature, then registers the Vault keys", async () => {
    const { commands, log } = world()
    await commands.addCard(card(OLD, 5n))
    expect(log).toEqual([
      [CALL.cosignAdd, OLD, undefined],
      [CALL.addCardCosigned],
      [CALL.register, VAULT, expect.stringContaining("secret"), true],
    ])
  })

  it("publishes the Vault instance before its first card", async () => {
    const { commands, log } = world({ published: false })
    await commands.addCard(card(OLD, 5n))
    expect(log.slice(0, 3)).toEqual([
      [CALL.publish],
      [CALL.cosignAdd, OLD, undefined],
      [CALL.addCardCosigned],
    ])
  })

  it("sends nothing when the co-signature names another card", async () => {
    const { commands, log } = world({ cosignHash: () => 99n })
    await expect(commands.addCard(card(OLD, 5n))).rejects.toMatchObject({
      code: "card.refused",
    })
    expect(log).toEqual([[CALL.cosignAdd, OLD, undefined]])
  })

  it("replaces a card by adding the new card to the same Vault", async () => {
    const { commands, log } = world()
    await commands.replace(card(OLD, 5n))
    expect(log.slice(0, 3)).toEqual([
      [CALL.replace, OLD],
      [CALL.cosignAdd, NEW, 5n],
      [CALL.addCardCosigned],
    ])
  })
})

describe("fast withdrawal", () => {
  it("asks for one co-signature for each token note, and sends them in turn", async () => {
    const { commands, log } = world({ maxNote: 100n * T })
    await commands.withdraw(VAULT, 250n * T)
    expect(log).toEqual([
      [CALL.cosignWithdraw, 100n * T],
      [CALL.withdraw],
      [CALL.cosignWithdraw, 100n * T],
      [CALL.withdraw],
      [CALL.cosignWithdraw, 50n * T],
      [CALL.withdraw],
    ])
  })
})

describe("recover access", () => {
  it("signs this account as the new cardholder with the recovery key of the account secret", async () => {
    const { commands, sent } = world()
    await commands.recover(VAULT)
    const [handle, input] = sent[0] as [
      { address: { toBigInt(): bigint } },
      { newCardholder: { toBigInt(): bigint }; nonce: bigint; expiry: bigint; sig: Uint8Array },
    ]
    expect(input.expiry).toBe(BigInt(CHAIN_SECONDS) + BigInt(RECOVERY_WINDOW_SECONDS))
    // The signature is deterministic, so the same inputs under the recovery key give the same bytes.
    const expected = signRecovery(deriveRecoveryKey(MSK), {
      vault: handle.address.toBigInt(),
      newCardholder: input.newCardholder.toBigInt(),
      nonce: input.nonce,
      expiry: input.expiry,
    })
    expect(input.sig).toEqual(expected)
  })
})

describe("shortfall, cardholder and fraud", () => {
  it("repays with the signed record of the shortfall", async () => {
    const { commands, sent } = world()
    const shortfall = {
      txnId: "t1",
      amount: 9n,
      record: {
        version: 1,
        card: 1n,
        txn: 2n,
        authTime: 3n,
        debited: 4n,
        credited: 0n,
        revision: 5n,
        sig: new Uint8Array(64),
        keySlot: 0,
      },
    } satisfies Shortfall
    await commands.repay(VAULT, shortfall, 20n)
    const [, record, limit, deposit] = sent[0] as [unknown, Shortfall["record"], bigint, bigint]
    expect(record.txn).toBe(2n)
    expect([limit, deposit]).toEqual([9n, 20n])
  })

  it("names the new account as the cardholder", async () => {
    const { commands, sent, refreshed } = world()
    await commands.setCardholder(VAULT, NEW_HOLDER)
    expect(String((sent[0] as unknown[])[1])).toContain(NEW_HOLDER.slice(2, 6))
    expect(refreshed).toContain(REFRESH.cardholder)
  })

  it("reports fraud to the Card System and reads the cards again", async () => {
    const { commands, log, refreshed } = world()
    await commands.reportFraud(card(OLD, 5n))
    expect(log).toEqual([[CALL.fraud, OLD]])
    expect(refreshed).toContain(REFRESH.cards)
  })
})
