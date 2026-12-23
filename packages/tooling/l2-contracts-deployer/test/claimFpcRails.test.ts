/**
 * The rails a deploy configures, read back from what it puts on chain (`config`) and from what it
 * publishes for clients (`policyManifest`): each rail's terms, its gate and the leaves of its
 * policy. A configured rail is immutable, so a wrong number or leaf here costs a new ClaimFPC.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { FunctionSelector, type ContractArtifact } from "@aztec-labs/stdlib/abi"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import {
  KIND_BY_ADDRESS,
  KIND_BY_ANY,
  KIND_BY_SELF,
  KIND_RELAY,
  parseClaimFpcPolicyManifest,
  type ClaimFpcConfig,
  type ClaimFpcPolicyManifest,
  type ClaimFpcRailPolicy,
} from "@obsidion/sdk"

import {
  MIGRATION_CLAIM_DEADLINE,
  NAME_PORTAL,
  NAME_PORTAL_RECIPIENT,
  SOURCE_PORTALS,
  TUPLE,
  buildConfig,
  migrationFeature,
  surface,
} from "./claimFpcHarness.js"

const AZTEC = 10n ** 18n
/** 0.001 and 0.0002 AZTEC per L1 gas, on every rail. */
const PRICE_CAPS = { maxAztecPerGas: 10n ** 15n, maxPriorityAztecPerGas: 2n * 10n ** 14n }

/** The rail table of the deploy, with the contract function behind each gate. */
const RAIL_TABLE = [
  {
    name: "registration",
    gate: "nameClaim",
    gateFunction: "_gate_name_claim",
    allowance: 1_000n * AZTEC,
    refillPeriod: 2_592_000n,
    ...PRICE_CAPS,
    maxRelayTip: 250n * AZTEC,
    maxLatencyTip: 0n,
  },
  {
    name: "registered",
    gate: "registration",
    gateFunction: "_gate_registration",
    allowance: 500n * AZTEC,
    refillPeriod: 86_400n,
    ...PRICE_CAPS,
    maxRelayTip: 250n * AZTEC,
    maxLatencyTip: 400n * AZTEC,
  },
  {
    name: "voucher",
    gate: "none",
    gateFunction: null,
    allowance: 250n * AZTEC,
    refillPeriod: 0n,
    ...PRICE_CAPS,
    maxRelayTip: 250n * AZTEC,
    maxLatencyTip: 0n,
  },
  {
    name: "migration",
    gate: "migration",
    gateFunction: "_gate_migration",
    allowance: 12_000n * AZTEC,
    refillPeriod: 604_800n,
    ...PRICE_CAPS,
    maxRelayTip: 1_000n * AZTEC,
    maxLatencyTip: 0n,
  },
] as const

/** The selectors of the relayed L1 functions, as solc's method identifiers give them. */
const L1_SELECTOR = {
  deployAndSweep: 0x801813f1,
  handleOps: 0x765e827f,
  withdraw: 0x3ccfd60b,
  aggregate3: 0x82ad56cb,
  depositAsFeeJuice: 0x4ab2e4ab,
  depositAsRelayBalance: 0xe3509e03,
  refundFrozenNotes: 0x6338e7e7,
  refundFrozenDeposit: 0x998b1475,
  refundUnprocessedDeposit: 0xefe65e92,
}
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11"
const RELAY_ARGS_SIZES = [16, 32, 64, 128, 256, 512, 1024, 2048]
/** The closed gate of a rail entered by gift: the contract's `GATE_NONE`. */
const GATE_NONE = 1n

interface Leaf {
  kind: number
  target: bigint
  selector: bigint
  gasCap: bigint
}

const relay = (target: string, selector: number, gasCap: bigint): Leaf => ({
  kind: KIND_RELAY,
  target: BigInt(target),
  selector: BigInt(selector),
  gasCap,
})

async function l2Selector(artifact: ContractArtifact, name: string): Promise<bigint> {
  const fn = artifact.functions.find((candidate) => candidate.name === name)
  if (!fn) throw new Error(`${artifact.name} has no ${name}`)
  const selector = await FunctionSelector.fromNameAndParameters(fn.name, fn.parameters)
  return selector.toField().toBigInt()
}

let fpc: ContractArtifact
let ledger: ContractArtifact
let config: ClaimFpcConfig
let manifest: ClaimFpcPolicyManifest
/** The published manifest as a client resolves it. */
let rails: ClaimFpcRailPolicy[]

beforeAll(async () => {
  ;({ claimFpcArtifact: fpc, relayLedgerArtifact: ledger } = await surface())
  ;({ config, policyManifest: manifest } = await buildConfig())
  rails = await parseClaimFpcPolicyManifest(JSON.parse(JSON.stringify(manifest)))
}, 120_000)

const leavesOf = (name: string): Leaf[] =>
  rails
    .find((rail) => rail.name === name)!
    .policy.witnesses.map(({ entry }) => ({
      kind: entry.kind,
      target: entry.target.toBigInt(),
      selector: entry.selector.toBigInt(),
      gasCap: entry.max_gas_limit,
    }))

/** The leaves every rail starts with. */
const SHARED_LEAVES = 1 + RELAY_ARGS_SIZES.length

describe("ClaimFPC rail terms", () => {
  it("configures the four rails of the rail table, in its order", () => {
    expect(
      config.rails.map((rail) => ({
        allowance: rail.allowance,
        refillPeriod: rail.refill_period,
        maxAztecPerGas: rail.max_aztec_per_gas,
        maxPriorityAztecPerGas: rail.max_priority_aztec_per_gas,
        maxRelayTip: rail.max_relay_tip,
        maxLatencyTip: rail.max_latency_tip,
      })),
    ).toEqual(
      RAIL_TABLE.map(
        ({ name: _name, gate: _gate, gateFunction: _gateFunction, ...terms }) => terms,
      ),
    )
  })

  it("publishes each rail under its name and gate, with the terms it configures", () => {
    expect(rails.map(({ policy: _policy, ...rail }) => rail)).toEqual(
      RAIL_TABLE.map(({ gateFunction: _gateFunction, ...rail }, railId) => ({ railId, ...rail })),
    )
  })

  it("runs each rail's gate function on subscribe, and none on the voucher rail", async () => {
    for (const [railId, { name, gateFunction }] of RAIL_TABLE.entries()) {
      const expected = gateFunction === null ? GATE_NONE : await l2Selector(fpc, gateFunction)
      expect(config.rails[railId]!.gate_selector.toBigInt(), name).toBe(expected)
    }
    // A function with the closed gate's selector would open the voucher rail to subscribers.
    for (const fn of fpc.functions) {
      expect(await l2Selector(fpc, fn.name), fn.name).not.toBe(GATE_NONE)
    }
  })
})

describe("ClaimFPC rail leaves", () => {
  it.each(RAIL_TABLE.map(({ name }) => name))(
    "starts the %s rail with BY_ANY and the eight relay forwarders",
    async (name) => {
      const forwarders = await Promise.all(
        RELAY_ARGS_SIZES.map(async (size) => ({
          kind: KIND_BY_SELF,
          target: 0n,
          selector: await l2Selector(fpc, `relay_${size}_fields`),
          gasCap: 0n,
        })),
      )
      expect(leavesOf(name).slice(0, SHARED_LEAVES)).toEqual([
        { kind: KIND_BY_ANY, target: 0n, selector: 0n, gasCap: 0n },
        ...forwarders,
      ])
    },
  )

  it("relays a sign-up's sweep on the registration rail", () => {
    expect(leavesOf("registration").slice(SHARED_LEAVES)).toEqual([
      relay(
        TUPLE.registrationSIPAFactory,
        L1_SELECTOR.deployAndSweep,
        RELAY_GAS_LIMITS.REGISTRATION_CAP,
      ),
    ])
  })

  it("opens the gift, the ledger's credit and the product's relays once registered", async () => {
    expect(leavesOf("registered").slice(SHARED_LEAVES)).toEqual([
      {
        kind: KIND_BY_SELF,
        target: 0n,
        selector: await l2Selector(fpc, "gift_voucher"),
        gasCap: 0n,
      },
      {
        kind: KIND_BY_ADDRESS,
        target: BigInt(TUPLE.relayLedger),
        selector: await l2Selector(ledger, "credit"),
        gasCap: 0n,
      },
      relay(
        TUPLE.depositSIPAFactory,
        L1_SELECTOR.deployAndSweep,
        RELAY_GAS_LIMITS.DEPOSIT_SWEEP_CAP,
      ),
      relay(
        TUPLE.addPasskeySIPAFactory,
        L1_SELECTOR.deployAndSweep,
        RELAY_GAS_LIMITS.ADD_PASSKEY_CAP,
      ),
      relay(TUPLE.entryPoint, L1_SELECTOR.handleOps, RELAY_GAS_LIMITS.RECORD_UPDATE_CAP),
      relay(TUPLE.oxideWithdrawer, L1_SELECTOR.withdraw, RELAY_GAS_LIMITS.WITHDRAWAL_CAP),
      relay(MULTICALL3, L1_SELECTOR.aggregate3, RELAY_GAS_LIMITS.OLD_FACTORY_SWEEP_CAP),
      relay(
        TUPLE.fpcFunderFeePool,
        L1_SELECTOR.depositAsFeeJuice,
        RELAY_GAS_LIMITS.FPC_FUNDING_CAP,
      ),
      relay(
        TUPLE.relayFunder,
        L1_SELECTOR.depositAsRelayBalance,
        RELAY_GAS_LIMITS.RELAY_FUNDING_CAP,
      ),
    ])
  })

  it("relays only a claimed paylink's exit on the voucher rail", () => {
    expect(leavesOf("voucher").slice(SHARED_LEAVES)).toEqual([
      relay(TUPLE.oxideWithdrawer, L1_SELECTOR.withdraw, RELAY_GAS_LIMITS.WITHDRAWAL_CAP),
    ])
  })

  it("relays the account update and each frozen portal's refunds on the migration rail", () => {
    expect(leavesOf("migration").slice(SHARED_LEAVES)).toEqual([
      relay(TUPLE.entryPoint, L1_SELECTOR.handleOps, RELAY_GAS_LIMITS.RECORD_UPDATE_CAP),
      ...SOURCE_PORTALS.flatMap((portal) => [
        relay(portal, L1_SELECTOR.refundFrozenNotes, RELAY_GAS_LIMITS.MIGRATION_CAP),
        relay(portal, L1_SELECTOR.refundFrozenDeposit, RELAY_GAS_LIMITS.MIGRATION_CAP),
        relay(portal, L1_SELECTOR.refundUnprocessedDeposit, RELAY_GAS_LIMITS.MIGRATION_CAP),
      ]),
    ])
  })

  it("names a frozen portal once when two migration features share it", async () => {
    const [portal] = SOURCE_PORTALS
    const features = [
      migrationFeature("fea-a", portal),
      migrationFeature("fea-b", portal.replace("b", "B")),
    ]
    const { l1 } = await surface({ ...TUPLE, features })
    expect(l1.migrationSourcePortals).toEqual([portal])
  })

  it("adds no refund to the migration rail when the manifest migrates no portal", async () => {
    const { l1 } = await surface({ ...TUPLE, features: undefined })
    expect(l1.migrationSourcePortals).toEqual([])
  })
})

describe("ClaimFPC config and manifest", () => {
  it("binds the manifest's relay ledger and the two deploy inputs", () => {
    expect(config.relay_ledger.toString()).toBe(TUPLE.relayLedger)
    expect(config.name_portal_recipient.toString()).toBe(NAME_PORTAL_RECIPIENT.toString())
    expect(config.migration_claim_deadline).toBe(MIGRATION_CLAIM_DEADLINE)
  })

  it("pins the oxide name portal as the L1 sender the registration gate accepts", () => {
    expect(config.name_portal_address.toString()).toBe(new Fr(BigInt(NAME_PORTAL)).toString())
  })

  it("publishes a version 3 manifest with the ledger and the configured roots", () => {
    expect(manifest).toMatchObject({ version: 3, depth: 6, relayLedger: TUPLE.relayLedger })
    // The parser recomputes each root from the published leaves and refuses a mismatch.
    expect(rails.map((rail) => rail.policy.root.toString())).toEqual(
      config.rails.map((rail) => rail.policy_root.toString()),
    )
    for (const rail of rails) {
      expect(rail.policy.relayLedger.toString(), rail.name).toBe(TUPLE.relayLedger)
    }
  })
})
