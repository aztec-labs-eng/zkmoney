/**
 * What revocable signers cost against the production alpha account. The same cheap sponsored call
 * is measured on `ObsidionAccountAlpha`, on `ZkMoneyAccount` signed by the original key and on
 * `ZkMoneyAccount` signed by an added key; `add_signer` and `remove_signer` are measured once each.
 * The results are printed as a markdown table.
 *
 * Gates come from profiling each circuit, without proving. Private gas is what the private kernel
 * accounts for the built transaction; total gas is the node's simulation of that transaction,
 * public calls included. Proof generation is off.
 *
 * Run:
 *   pnpm test:sandbox test/zkmoney_account/revocableSignersCost.sandbox.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { Gas } from "@aztec/stdlib/gas"
import type { ExecutionPayload } from "@aztec/stdlib/tx"
import { DEFAULT_CONTRACTS, getHardcodedArtifact, type ContractName } from "@obsidion/contracts"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { TIMEOUT } from "../utils/constants.js"
import { profileExecutionPayload, type ExecutionStep, type Profiled } from "../utils/profiler.js"
import { SoftwareWebauthnKey } from "../utils/softwareWebauthn.js"
import {
  SIGNER_OP_ADD,
  SIGNER_OP_REMOVE,
  addSignerPayload,
  build,
  cheapCallPayload,
  createAccount,
  land,
  removeSignerPayload,
  setupZkMoney,
  signerChangeWitness,
  type ZkMoneyHarness,
} from "./helpers.js"

/** The test wallet, creating production `ObsidionAccountAlpha` instances. */
class ProductionAccountWallet extends ObsidionWalletTest {
  protected override getAccountContractName(): ContractName {
    return DEFAULT_CONTRACTS.obsidionAccountAlpha
  }

  // The `ContractService` under test resolves classes, not names.
  protected override async getAccountArtifact(): Promise<ContractArtifact> {
    return getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlpha)
  }
}

interface Measurement {
  label: string
  /** The account function the case exercises, as the profiler names its step. */
  step: string
  stepGates: number
  totalGates: number
  steps: ExecutionStep[]
  privateGas: Gas
  nullifiers: number
  noteHashes: number
  privateLogs: number
  totalGas: Gas
}

let h: ZkMoneyHarness
const measured: Record<"alpha" | "original" | "added" | "addSigner" | "removeSigner", Measurement> =
  {} as never

async function measure(
  label: string,
  step: string,
  wallet: ObsidionWalletTest,
  payload: ExecutionPayload,
  from: AztecAddress,
  profiled: Profiled,
  additionalScopes: AztecAddress[] = [],
): Promise<Measurement> {
  const stepGates = profiled.steps.find((s) => s.method === step)?.gateCount
  if (stepGates === undefined) {
    throw new Error(`No step ${step} in ${profiled.steps.map((s) => s.method).join(", ")}`)
  }

  const tx = await build(wallet, payload, from, additionalScopes)
  const simulated = await h.node.simulatePublicCalls(tx)
  expect(simulated.revertReason).toBeUndefined()
  await land(tx)

  return {
    label,
    step,
    stepGates,
    totalGates: profiled.totalGateCount,
    steps: profiled.steps,
    privateGas: tx.data.gasUsed,
    nullifiers: tx.data.getNonEmptyNullifiers().length,
    noteHashes: tx.data.getNonEmptyNoteHashes().length,
    privateLogs: tx.data.getNonEmptyPrivateLogs().length,
    totalGas: simulated.gasUsed.totalGas,
  }
}

/** The cheap call sent from `from` through its own entrypoint. */
async function measureSend(
  label: string,
  step: string,
  wallet: ObsidionWalletTest,
  from: AztecAddress,
): Promise<Measurement> {
  const payload = await cheapCallPayload(wallet)
  const profiled = await profileExecutionPayload(wallet, payload, { from })
  return measure(label, step, wallet, payload, from, profiled)
}

/** A signer change sent by the unrelated account, with `account` in scope. */
async function measureSignerChange(
  label: string,
  step: string,
  payload: ExecutionPayload,
  account: AztecAddress,
): Promise<Measurement> {
  const result = await h.wallet.profileTx(payload, {
    from: h.caller,
    additionalScopes: [account],
    profileMode: "gates",
    skipProofGeneration: true,
  })
  const steps = result.executionSteps.map((s, i) => ({
    id: i + 1,
    method: s.functionName,
    gateCount: s.gateCount ?? 0,
  }))
  const totalGateCount = steps.reduce((sum, s) => sum + s.gateCount, 0)
  return measure(label, step, h.wallet, payload, h.caller, { steps, totalGateCount }, [account])
}

const n = (value: number) => value.toLocaleString("en-US")
const gas = (value: Gas) => `${n(value.daGas)} / ${n(value.l2Gas)}`

function renderTable(rows: Measurement[]): string {
  const header = [
    "Case",
    "Account function",
    "Function gates",
    "Total gates",
    "Private gas (DA / L2)",
    "Nullifiers",
    "Note hashes",
    "Private logs",
    "Total gas (DA / L2)",
  ]
  const alignment = ["---", "---", ...header.slice(2).map(() => "---:")]
  const cells = rows.map((m) => [
    m.label,
    `\`${m.step}\``,
    n(m.stepGates),
    n(m.totalGates),
    gas(m.privateGas),
    m.nullifiers,
    m.noteHashes,
    m.privateLogs,
    gas(m.totalGas),
  ])
  return [header, alignment, ...cells].map((row) => `| ${row.join(" | ")} |`).join("\n")
}

function renderSteps(rows: Measurement[]): string {
  return rows
    .map((m) => `${m.label}: ${m.steps.map((s) => `${s.method}=${s.gateCount}`).join(", ")}`)
    .join("\n")
}

beforeAll(async () => {
  h = await setupZkMoney("cost")
  const alphaWallet = new ProductionAccountWallet(h.wallet.pxe, h.node)
  const original = new SoftwareWebauthnKey()
  const added = new SoftwareWebauthnKey()
  const alpha = (await createAccount(alphaWallet, new SoftwareWebauthnKey())).getAddress()
  const zkMoney = await createAccount(h.wallet, original)
  const address = zkMoney.getAddress()

  measured.alpha = await measureSend(
    "alpha, its key",
    "ObsidionAccountAlpha:entrypoint",
    alphaWallet,
    alpha,
  )
  measured.original = await measureSend(
    "zkmoney, original key",
    "ZkMoneyAccount:entrypoint",
    h.wallet,
    address,
  )
  measured.addSigner = await measureSignerChange(
    "zkmoney, add_signer",
    "ZkMoneyAccount:add_signer",
    await addSignerPayload(
      h,
      address,
      added,
      await signerChangeWitness(h, address, SIGNER_OP_ADD, added, original),
    ),
    address,
  )
  zkMoney.setAuthProvider(added.provider())
  measured.added = await measureSend(
    "zkmoney, added key",
    "ZkMoneyAccount:entrypoint",
    h.wallet,
    address,
  )
  measured.removeSigner = await measureSignerChange(
    "zkmoney, remove_signer",
    "ZkMoneyAccount:remove_signer",
    await removeSignerPayload(
      h,
      address,
      added,
      await signerChangeWitness(h, address, SIGNER_OP_REMOVE, added, original),
    ),
    address,
  )
}, TIMEOUT * 2)

afterAll(() => {
  const rows = [
    measured.alpha,
    measured.original,
    measured.added,
    measured.addSigner,
    measured.removeSigner,
  ].filter(Boolean)
  console.log(`\n${renderTable(rows)}\n\nGates per step\n${renderSteps(rows)}\n`)
  h?.restoreContractService()
})

describe("ZkMoneyAccount cost against ObsidionAccountAlpha", () => {
  it("the same send has the same private gas and side-effect counts on all three", () => {
    const sends = [measured.alpha, measured.original, measured.added]
    const footprint = (m: Measurement) => ({
      daGas: m.privateGas.daGas,
      l2Gas: m.privateGas.l2Gas,
      nullifiers: m.nullifiers,
      noteHashes: m.noteHashes,
      privateLogs: m.privateLogs,
    })

    for (const send of sends) expect(footprint(send)).toEqual(footprint(measured.alpha))
  })

  it("the ZkMoneyAccount entrypoint has one gate count, whichever key signs", () => {
    expect(measured.added.stepGates).toBe(measured.original.stepGates)
  })

  it("the ZkMoneyAccount entrypoint has more gates than the alpha entrypoint", () => {
    expect(measured.original.stepGates).toBeGreaterThan(measured.alpha.stepGates)
  })
})
