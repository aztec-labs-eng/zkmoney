import { describe, expect, it } from "vitest"
import type { Address, Hash } from "viem"
import type { SIPADepositPhase } from "@obsidion/core/types"
import {
  sipaDepositTransition,
  type SipaDepositEvent,
} from "../../../src/engine/deposits/sipaDepositTransition"
import {
  verifiedReadiness,
  type SipaDeposit,
  type SIPASweep,
  type VerifiedAuthorization,
  type VerifiedWitness,
} from "../../../src/engine/deposits/sipaDeposits"

const NOW = 1_000_000
const SIPA = "0x00000000000000000000000000000000000000a1" as Address
const HASH = `0x${"ab".repeat(32)}` as Hash
const OTHER_HASH = `0x${"cd".repeat(32)}` as Hash
const NETWORK = "0x00000000000000000000000000000000000000E1"

const PHASES: SIPADepositPhase[] = [
  "resolved",
  "funding",
  "funded",
  "broadcast",
  "sweeping",
  "pendingClaim",
  "claimed",
  "failed",
  "recoverable",
  "recovered",
]
const SETTLED = new Set<SIPADepositPhase>(["claimed", "failed", "recovered"])
const BEFORE_SWEEP = new Set<SIPADepositPhase>(["resolved", "funding", "funded", "broadcast"])

const record = (over: Partial<SipaDeposit> = {}): SipaDeposit => ({
  sipaAddress: SIPA,
  version: 2,
  recipientL2Address: "0xrecipient",
  messageSecret: "0xsecret",
  recipientHash: "0xhash",
  recoveryAddress: "0xrecovery",
  l1ChainId: 1,
  networkId: NETWORK.toLowerCase(),
  amountAtomic: "0",
  tokenSymbol: "DAI",
  phase: "broadcast",
  startTime: 1,
  ...over,
})

const sweep = (inboxIndex: string): SIPASweep => ({
  inboxIndex,
  sweepTxHash: HASH,
  netAmount: "5",
})

/**
 * Every event, and the phase it leaves a record in from each phase: a phase, `undefined` when the
 * record is left as it is, or `null` when it goes.
 */
const TABLE: [
  string,
  SipaDepositEvent,
  (from: SIPADepositPhase) => SIPADepositPhase | null | undefined,
][] = [
  ["derived", { type: "derived", fields: { ...record(), networkId: NETWORK } }, () => undefined],
  ["seeded", { type: "seeded", fields: { ...record(), networkId: NETWORK } }, () => undefined],
  [
    "rotationSeeded",
    { type: "rotationSeeded", fields: { ...record(), networkId: NETWORK } },
    () => undefined,
  ],
  [
    "discovered",
    { type: "discovered", fields: { ...record(), networkId: NETWORK } },
    () => undefined,
  ],
  [
    "directBatch",
    { type: "directBatch", fields: { ...record(), networkId: NETWORK } },
    () => undefined,
  ],
  ["imported", { type: "imported", fields: { ...record(), networkId: NETWORK } }, () => undefined],
  [
    "observed, no funds",
    { type: "observed", fields: { phase: "sweeping" } },
    (from) => (SETTLED.has(from) ? from : "sweeping"),
  ],
  [
    "observed, new funds",
    { type: "observed", fields: { phase: "sweeping", amountAtomic: "3000000000000000000" } },
    () => "sweeping",
  ],
  ["misfiled", { type: "misfiled" }, () => undefined],
  ["republishDue", { type: "republishDue", at: NOW }, (from) => from],
  [
    "sweepRowsStamped",
    {
      type: "sweepRowsStamped",
      networkId: NETWORK,
      pinned: {
        portal: SIPA,
        l2Token: "0xl2",
        token: { address: SIPA, symbol: "DAI", decimals: 18 },
      },
    },
    () => undefined,
  ],
  ["claimLanded", { type: "claimLanded", inboxIndex: "7", at: NOW }, (from) => from],
  ["claimed", { type: "claimed", sweep: sweep("7") }, () => "claimed"],
  [
    "shown",
    { type: "shown", at: NOW },
    (from) => (from === "broadcast" || from === "resolved" ? from : undefined),
  ],
  ["fundingSent", { type: "fundingSent", fields: { fundingTxHash: HASH } }, (from) => from],
  [
    "sweepSent",
    { type: "sweepSent", txHash: HASH },
    (from) => (BEFORE_SWEEP.has(from) ? "sweeping" : from),
  ],
  ["recoverySent", { type: "recoverySent", txHash: HASH }, (from) => from],
  [
    "recoverySent, confirmed",
    { type: "recoverySent", txHash: HASH, confirmed: true },
    () => "recovered",
  ],
  [
    "recoverySent, if unsettled",
    { type: "recoverySent", txHash: HASH, confirmed: true, ifUnsettled: true },
    (from) => (SETTLED.has(from) ? undefined : "recovered"),
  ],
  ["recoveryReverted", { type: "recoveryReverted", txHash: OTHER_HASH }, () => undefined],
  ["reentered", { type: "reentered" }, (from) => (from === "recovered" ? "broadcast" : undefined)],
]

describe("sipaDepositTransition: every event from every phase", () => {
  for (const [name, event, expected] of TABLE) {
    it.each(PHASES)(`${name} from %s`, (from) => {
      const next = sipaDepositTransition(record({ phase: from }), event, NOW)
      const want = expected(from)
      if (want === undefined) expect(next).toBeUndefined()
      else if (want === null) expect(next).toBeNull()
      else expect(next?.phase).toBe(want)
    })
  }
})

describe("sipaDepositTransition", () => {
  it("creates a record only from a creation event, stamped with its network in lowercase", () => {
    const fields = { ...record({ phase: "claimed" }), networkId: NETWORK }
    expect(sipaDepositTransition(undefined, { type: "discovered", fields }, NOW)).toMatchObject({
      networkId: NETWORK.toLowerCase(),
      endTime: NOW,
    })
    expect(sipaDepositTransition(undefined, { type: "shown", at: NOW }, NOW)).toBeUndefined()
    expect(() =>
      sipaDepositTransition(
        undefined,
        { type: "seeded", fields: { ...fields, networkId: "" } },
        NOW,
      ),
    ).toThrow()
  })

  it("fills only the empty fields of an existing record; a seed also fills its fee", () => {
    const held = record({ messageSecret: "", origin: undefined, registrationFee: undefined })
    const fields = {
      ...record({ messageSecret: "0xnew", recipientHash: "0xother", registrationFee: "140" }),
      networkId: NETWORK,
    }
    expect(sipaDepositTransition(held, { type: "discovered", fields }, NOW)).toMatchObject({
      messageSecret: "0xnew",
      recipientHash: "0xhash",
      registrationFee: undefined,
    })
    expect(sipaDepositTransition(held, { type: "seeded", fields }, NOW)).toMatchObject({
      registrationFee: "140",
    })
  })

  it("gives a direct deposit its batch's amount once", () => {
    const direct = { recipientCommitment: "0xc0" as Address }
    const fields = { ...record({ direct: { ...direct, expected: "9" } }), networkId: NETWORK }
    const held = record({ direct })
    expect(sipaDepositTransition(held, { type: "directBatch", fields }, NOW)?.direct).toEqual({
      ...direct,
      expected: "9",
    })
    const priced = record({ direct: { ...direct, expected: "1" } })
    expect(sipaDepositTransition(priced, { type: "directBatch", fields }, NOW)).toBeUndefined()
  })

  it("merges claims and observations in either order", () => {
    const pending = [
      { inboxIndex: "7", amount: "5", messageKey: HASH, blockNumber: "1", sweepTxHash: HASH },
      { inboxIndex: "8", amount: "5", messageKey: HASH, blockNumber: "1", sweepTxHash: HASH },
    ]
    const observed = { type: "observed", fields: { pendingSweeps: pending } } as const
    const claimed = { type: "claimed", sweep: sweep("7") } as const
    const start = record({ phase: "pendingClaim" })
    const a = sipaDepositTransition(sipaDepositTransition(start, observed, NOW)!, claimed, NOW)!
    const b = sipaDepositTransition(sipaDepositTransition(start, claimed, NOW)!, observed, NOW)!
    for (const next of [a, b]) {
      expect(next.claimedInboxIndexes).toEqual(["7"])
      expect(next.pendingSweeps?.map((s) => s.inboxIndex)).toEqual(["8"])
      expect(next.sweeps?.map((s) => s.inboxIndex)).toEqual(["7"])
    }
  })

  it("leaves a record on its newer pending sweep when an older one is claimed", () => {
    const pending = ["7", "8"].map((inboxIndex) => ({
      inboxIndex,
      amount: "5",
      messageKey: HASH,
      blockNumber: "1",
      sweepTxHash: HASH,
    }))
    const start = record({ phase: "pendingClaim", inboxIndex: "8", pendingSweeps: pending })
    const older = {
      type: "claimed",
      sweep: sweep("7"),
    } as const

    const next = sipaDepositTransition(start, older, NOW)!

    expect(next).toMatchObject({
      phase: "pendingClaim",
      inboxIndex: "8",
      claimedInboxIndexes: ["7"],
    })
    expect(next.endTime).toBeUndefined()
    const newer = {
      type: "claimed",
      sweep: sweep("8"),
    } as const
    expect(sipaDepositTransition(next, newer, NOW)).toMatchObject({
      phase: "claimed",
      inboxIndex: "8",
    })
  })

  it("ends claimed when an older sweep is claimed after a newer one, with or without a scan between", () => {
    const pending = ["7", "8"].map((inboxIndex) => ({
      inboxIndex,
      amount: "5",
      messageKey: HASH,
      blockNumber: "1",
      sweepTxHash: HASH,
    }))
    const start = record({ phase: "pendingClaim", inboxIndex: "8", pendingSweeps: pending })
    const newerClaimed = sipaDepositTransition(start, { type: "claimed", sweep: sweep("8") }, NOW)!
    const scanned = sipaDepositTransition(
      newerClaimed,
      {
        type: "observed",
        fields: { phase: "pendingClaim", inboxIndex: "7", pendingSweeps: pending.slice(0, 1) },
      },
      NOW,
    )!
    expect(scanned.phase).toBe("pendingClaim")

    const older = { type: "claimed", sweep: sweep("7") } as const
    expect(sipaDepositTransition(newerClaimed, older, NOW)).toMatchObject({
      phase: "claimed",
      inboxIndex: "8",
      pendingSweeps: undefined,
    })
    expect(sipaDepositTransition(scanned, older, NOW)).toMatchObject({
      phase: "claimed",
      pendingSweeps: undefined,
    })
  })

  it("stamps the terminal time once", () => {
    const done = sipaDepositTransition(record(), { type: "claimed", sweep: sweep("7") }, NOW)!
    expect(done.endTime).toBe(NOW)
    const again = sipaDepositTransition(done, { type: "claimed", sweep: sweep("8") }, NOW + 5)!
    expect(again.endTime).toBe(NOW)
    expect(again.claimedInboxIndexes).toEqual(["7", "8"])
  })

  it("removes only a replayed registration record no sweep ever touched", () => {
    const misfiled = record({ intent: "registration", replayed: true })
    expect(sipaDepositTransition(misfiled, { type: "misfiled" }, NOW)).toBeNull()
    const swept = { ...misfiled, sweepTxHash: HASH }
    expect(sipaDepositTransition(swept, { type: "misfiled" }, NOW)).toBeUndefined()
  })

  it("sets a sweep's hash once, and restarts only an unfunded record's clock", () => {
    const sent = sipaDepositTransition(record(), { type: "sweepSent", txHash: HASH }, NOW)!
    expect(sent).toMatchObject({ phase: "sweeping", sweepTxHash: HASH })
    expect(
      sipaDepositTransition(sent, { type: "sweepSent", txHash: OTHER_HASH }, NOW),
    ).toBeUndefined()
    expect(sipaDepositTransition(record(), { type: "shown", at: NOW }, NOW)?.startTime).toBe(NOW)
    const funded = record({ amountAtomic: "5000000000000000000" })
    expect(sipaDepositTransition(funded, { type: "shown", at: NOW }, NOW)).toBeUndefined()
  })

  it("stamps a funding transfer without blanking a stored field, and only onto a record", () => {
    const fields = { fundingTxHash: HASH, tokenSymbol: undefined }
    const event: SipaDepositEvent = { type: "fundingSent", fields }
    const stamped = sipaDepositTransition(record({ tokenSymbol: "DAI" }), event, NOW)
    expect(stamped).toMatchObject({ tokenSymbol: "DAI", fundingTxHash: HASH })
    expect(sipaDepositTransition(undefined, event, NOW)).toBeUndefined()
  })

  it("names the token a confirmed recovery moved, and clears a reverted one's hash", () => {
    const token = { tokenAddress: SIPA, tokenSymbol: "USDC", tokenDecimals: 6 }
    const recovered = sipaDepositTransition(
      record({ phase: "recoverable" }),
      { type: "recoverySent", txHash: HASH, confirmed: true, token },
      NOW,
    )
    expect(recovered).toMatchObject({
      phase: "recovered",
      recoveryTxHash: HASH,
      ...token,
      endTime: NOW,
    })
    const stamped = record({ phase: "recoverable", recoveryTxHash: HASH })
    expect(
      sipaDepositTransition(stamped, { type: "recoveryReverted", txHash: HASH }, NOW)
        ?.recoveryTxHash,
    ).toBeUndefined()
  })

  it("stamps version 1 sweeps with the one bridge they settled on, on this network only", () => {
    const pinned = {
      portal: SIPA,
      l2Token: "0xl2",
      token: { address: SIPA, symbol: "DAI", decimals: 18 },
    }
    const old = record({ version: 1, inboxIndex: "7", fee: "3", sweeps: [sweep("7")] })
    const event = { type: "sweepRowsStamped", networkId: NETWORK, pinned } as const
    expect(sipaDepositTransition(old, event, NOW)).toMatchObject({
      version: 2,
      sweeps: [{ ...sweep("7"), portal: SIPA, l2Token: "0xl2", tokenSymbol: "DAI", fee: "3" }],
    })
    const elsewhere = { ...old, networkId: "0xother" }
    expect(sipaDepositTransition(elsewhere, event, NOW)).toBeUndefined()
  })
})

describe("sipaDepositTransition: a verified address", () => {
  /** Seven days after `NOW`, in Unix seconds. */
  const DEADLINE = NOW / 1000 + 7 * 86_400
  const verified = (...authorizations: VerifiedAuthorization[]) =>
    record({ verified: { authorizations } })
  const authorizing = (operationId: string, deadline = DEADLINE): SipaDepositEvent => ({
    type: "verifiedAuthorizing",
    authorization: { operationId, deadline, maxAmount: "100" },
  })
  const broadcasting = (
    authorization: string,
    witness: VerifiedWitness,
    operationId: string,
  ): SipaDepositEvent => ({ type: "verifiedBroadcasting", authorization, witness, operationId })
  const settled = (operationId: string): SipaDepositEvent => ({
    type: "verifiedSettled",
    operationId,
  })
  const dropped = (operationId: string): SipaDepositEvent => ({
    type: "verifiedDropped",
    operationId,
  })

  it("is ready once a broadcast lands, each step done when its own Operation settles", () => {
    const steps: [SipaDepositEvent, string][] = [
      [authorizing("auth-1"), "authorizing"],
      [broadcasting("auth-1", "log", "log-1"), "authorizing"],
      [settled("auth-1"), "publishing"],
      [broadcasting("auth-1", "log", "log-1"), "publishing"],
      [settled("log-1"), "ready"],
      // The Outbox witness is sent once the proof is in, and the portal then refuses a log witness.
      [broadcasting("auth-1", "outbox", "outbox-1"), "publishing"],
      [settled("outbox-1"), "ready"],
    ]
    let current = verified()
    for (const [event, status] of steps) {
      current = sipaDepositTransition(current, event, NOW) ?? current
      expect(verifiedReadiness(current, NOW).status).toBe(status)
    }
    expect(current.verified?.authorizations).toMatchObject([
      { log: { landed: true }, outbox: { landed: true } },
    ])
  })

  const older: VerifiedAuthorization = {
    operationId: "auth-1",
    deadline: DEADLINE,
    maxAmount: "100",
    authorized: true,
    outbox: { operationId: "outbox-1" },
  }
  const newest: VerifiedAuthorization = {
    operationId: "auth-2",
    deadline: DEADLINE + 86_400,
    maxAmount: "100",
    authorized: true,
    log: { operationId: "log-2", landed: true },
    outbox: { operationId: "outbox-2" },
  }
  const both = verified(older, newest)
  it.each<[string, SipaDeposit, SipaDepositEvent]>([
    ["a repeated settle of the authorization", both, settled("auth-2")],
    ["a repeated settle of a broadcast", both, settled("log-2")],
    [
      "a broadcast of an authorization older than the newest authorized one",
      both,
      broadcasting("auth-1", "outbox", "x"),
    ],
    ["a repeated broadcast", both, broadcasting("auth-2", "outbox", "outbox-2")],
    [
      "a new broadcast of a witness that landed",
      verified({ ...newest, log: undefined, outbox: { operationId: "outbox-2", landed: true } }),
      broadcasting("auth-2", "outbox", "x"),
    ],
    [
      "a log witness after an Outbox one",
      verified({ ...newest, log: undefined }),
      broadcasting("auth-2", "log", "x"),
    ],
    [
      "a broadcast before its authorization settles",
      verified({ ...newest, authorized: undefined, log: undefined, outbox: undefined }),
      broadcasting("auth-2", "log", "x"),
    ],
    ["a dropped broadcast that never settled", both, dropped("outbox-2")],
    [
      "a dropped authorization that never settled",
      verified({ ...newest, authorized: undefined, log: undefined, outbox: undefined }),
      dropped("auth-2"),
    ],
    ["a repeated authorization", both, authorizing("auth-2", newest.deadline)],
    ["an authorization older than the newest", both, authorizing("auth-3")],
    ["an authorization past its deadline", verified(), authorizing("auth-3", NOW / 1000)],
    ["a verified step on a plain address", record(), authorizing("auth-1")],
    [
      "a new broadcast of a witness that landed after the newest sweep",
      record({
        verified: {
          authorizations: [{ ...newest, outbox: { operationId: "o", landed: true, after: "7" } }],
        },
        claimedInboxIndexes: ["7"],
      }),
      broadcasting("auth-2", "outbox", "x"),
    ],
  ])("ignores %s", (_, before, event) => {
    expect(sipaDepositTransition(before, event, NOW)).toBeUndefined()
  })

  it("broadcasts under the newest authorized authorization past a newer one that failed, and settles a step on any", () => {
    const failed = { operationId: "auth-3", deadline: newest.deadline + 86_400, maxAmount: "100" }
    let current = verified(older, { ...newest, outbox: undefined }, failed)
    for (const event of [
      broadcasting("auth-2", "outbox", "outbox-2"),
      settled("outbox-2"),
      settled("outbox-1"),
    ]) {
      const next = sipaDepositTransition(current, event, NOW)
      expect(next).toBeDefined()
      current = next!
    }
    expect(current.verified?.authorizations).toMatchObject([
      { operationId: "auth-1", outbox: { operationId: "outbox-1", landed: true } },
      { operationId: "auth-2", outbox: { operationId: "outbox-2", landed: true } },
      failed,
    ])
  })

  it("sends a landed broadcast again once the address is swept after it, until that one lands", () => {
    let current: SipaDeposit = {
      ...verified({ ...newest, outbox: { operationId: "outbox-2", landed: true } }),
      claimedInboxIndexes: ["7"],
    }
    const steps: [SipaDepositEvent, string, "taken" | "ignored"][] = [
      [broadcasting("auth-2", "outbox", "outbox-3"), "publishing", "taken"],
      [settled("outbox-3"), "ready", "taken"],
      [broadcasting("auth-2", "outbox", "outbox-4"), "ready", "ignored"],
    ]
    for (const [event, status, outcome] of steps) {
      const next = sipaDepositTransition(current, event, NOW)
      expect(next === undefined ? "ignored" : "taken").toBe(outcome)
      current = next ?? current
      expect(verifiedReadiness(current, NOW).status).toBe(status)
    }
    expect(current.verified?.authorizations.at(-1)?.outbox).toEqual({
      operationId: "outbox-3",
      landed: true,
      after: "7",
    })
  })

  it("drops the authorizations past their deadline when a new one is sent", () => {
    const expired = { ...older, operationId: "auth-0", deadline: NOW / 1000 - 1 }
    const next = sipaDepositTransition(verified(expired, older), authorizing("auth-2"), NOW)
    expect(next?.verified?.authorizations.map((a) => a.operationId)).toEqual(["auth-1", "auth-2"])
  })

  it("holds no plain broadcast, owed, republished or kept from a record that held only it", () => {
    const owed: SipaDepositEvent = {
      type: "broadcastOwed",
      address: SIPA,
      owed: { kind: "deposit", source: { type: "slot" } },
      at: NOW,
    }
    const resweepable = record({
      verified: { authorizations: [] },
      origin: { resweepable: true } as SipaDeposit["origin"],
    })
    expect(sipaDepositTransition(resweepable, owed, NOW)).toBeUndefined()
    expect(
      sipaDepositTransition(
        resweepable,
        { type: "broadcastRepublish", sinceBlock: 1, at: NOW },
        NOW,
      ),
    ).toBeUndefined()
    const stub = sipaDepositTransition(undefined, owed, NOW)!
    const derived = sipaDepositTransition(
      stub,
      { type: "derived", fields: { ...verified(), networkId: NETWORK } },
      NOW,
    )
    expect(derived).toMatchObject({ verified: { authorizations: [] } })
    expect(derived?.broadcast).toBeUndefined()
  })
})
