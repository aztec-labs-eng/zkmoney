import {
  moveProgress,
  type BackupRotationPlan,
  type BackupRotationStored,
} from "@obsidion/front-core"
import type { EntryConditions } from "./backupPasskeyEntry"
import type { RotationSteps, SettledPhase, Settlement } from "./backupPasskeyAdd"

/**
 * The rotation's account steps as a timed walk-through: the approval resolves without a prompt,
 * the network always pays, and the funding settles phase by phase on a timer. The two-key address
 * is the only real part; nothing here touches the account.
 */
export interface DemoRotationOptions {
  /** The real two-key address for the root and backup keys. */
  deriveAddress(pubkeys: readonly string[]): Promise<string>
  /** Milliseconds per settled phase. */
  tick?: number
}

const DAI = 10n ** 18n
export const DEMO_FUNDING_AMOUNT = 2n * DAI
const DEMO_CREDITED = (14n * DAI) / 10n
const ZERO_ADDRESS = `0x${"00".repeat(20)}` as const
const ZERO_WORD = `0x${"00".repeat(32)}` as const
const ZERO_CONDITION = { target: ZERO_ADDRESS, data: "0x", resultHash: ZERO_WORD } as const
/** Nothing is signed here; the record still carries a change of the shape the settlement reads. */
export const DEMO_ROTATION: BackupRotationStored = {
  owner: ZERO_ADDRESS,
  intent: {
    rollupVersion: "0",
    precondition: ZERO_CONDITION,
    postcondition: ZERO_CONDITION,
    recipientCommitment: ZERO_WORD,
    owner: ZERO_ADDRESS,
    nonce: "0",
    callData: "0x",
    accountGasLimits: ZERO_WORD,
  },
  sharedSecretSalt: ZERO_WORD,
  nonce: "0",
  builtOver: {
    l2Address: ZERO_WORD,
    rollupVersion: "0",
    publicKey: { x: "0", y: "0" },
    resolverOperator: ZERO_ADDRESS,
  },
  expectedKeys: [],
  implementation: ZERO_ADDRESS,
  deployArgs: {
    implementation: ZERO_ADDRESS,
    intentHash: ZERO_WORD,
    recoveryCommitment: ZERO_WORD,
    rollupVersion: "0",
    resweepable: false,
    forwardingTable: ZERO_ADDRESS,
  },
  sipa: ZERO_ADDRESS,
  add: { pubkey: { qx: ZERO_WORD, qy: ZERO_WORD }, credentialId: "0x", envelope: "0x" },
  signature: "0x",
}

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted()
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort)
      resolve()
    }, ms)
    const abort = () => {
      clearTimeout(timer)
      reject(
        signal?.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"),
      )
    }
    signal?.addEventListener("abort", abort, { once: true })
  })

export function demoRotation({ deriveAddress, tick = 1500 }: DemoRotationOptions): {
  steps: RotationSteps
  settlement: Settlement
} {
  const steps: RotationSteps = {
    async prepare({ rootPubkeyHex, backup }): Promise<BackupRotationPlan> {
      return {
        address: await deriveAddress([rootPubkeyHex, backup.pubkeyHex]),
        fundingAmount: DEMO_FUNDING_AMOUNT.toString(),
        credited: DEMO_CREDITED.toString(),
        approvals: 1,
        moves: 2,
      }
    },
    sign: async (_plan, signal) => {
      await wait(tick, signal)
      return DEMO_ROTATION
    },
    quote: async () => "ok",
  }
  const settlement: Settlement = {
    fund: () => wait(tick),
    // Continues from the record's phase, as a resume would.
    async watch(record, onPhase, signal) {
      const sequence: [SettledPhase, { included: number; total: number }?][] = [
        ["funded"],
        ["swept"],
        ["rerooted"],
        ["moved", { included: 1, total: 2 }],
        ["moved", { included: 2, total: 2 }],
        ["done"],
      ]
      let reached = -1
      const included = moveProgress(record)?.included ?? 0
      sequence.forEach(([phase, moved], i) => {
        if (phase === record.phase && (moved?.included ?? 0) === included) reached = i
      })
      for (const [phase, moved] of sequence.slice(reached + 1)) {
        await wait(tick, signal)
        await onPhase(phase, moved)
      }
    },
  }
  return { steps, settlement }
}

/** The entry conditions the demo answers on its own, with no read: everything in order. */
export const demoEntryFacts: Omit<EntryConditions, "sessionIsRoot" | "verified" | "registered"> = {
  routeLive: true,
  withdrawalInFlight: false,
  historicBalance: false,
  balance: 10n * DAI,
  fundingAmount: DEMO_FUNDING_AMOUNT,
  chunk: { kind: "fits" },
  plan: true,
  usesLeft: true,
}
