import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { ContractStep } from "@aztec-labs/aztec/deploy"
import { TESTNET_RELAY_DEFAULTS } from "../src/relay/relaySponsorInputs.js"
import {
  RELAY_SPONSOR_STEP,
  gasLimitSet,
  gasLimitStepId,
  relaySponsorSteps,
  tipCapsSet,
} from "../src/relay/relaySponsorSteps.js"
import type { SponsoredLimit } from "../src/relay/relaySponsorTargets.js"

const ADMIN = AztecAddress.fromStringUnsafe(`0x${"0a".repeat(32)}`)
const LEDGER = `0x${"1a".repeat(32)}`
const inputs = {
  ledger: LEDGER,
  vault: `0x${"2b".repeat(20)}`,
  executor: `0x${"3c".repeat(20)}`,
  ...TESTNET_RELAY_DEFAULTS,
  openTargets: [],
}
const limit: SponsoredLimit = {
  target: "fpcFunderFeePool",
  signature: "depositAsFeeJuice()",
  gasLimit: 400_000n,
  address: `0x${"f5".repeat(20)}`,
  selector: 0x4ab2e4ab,
}
const artifact = {} as ContractArtifact
const resolver = {
  account: () => ADMIN,
  contract: () => {
    throw new Error("unused")
  },
}

/** The sponsor's two admin functions, over the values that were set last. */
function sponsor(last: { gasLimit?: bigint; relay?: bigint; latency?: bigint }, failure?: Error) {
  const reverting = (ok: boolean, message: string) => ({
    simulate: async () => {
      if (failure) throw failure
      if (!ok) throw new Error(`Assertion failed: ${message}`)
    },
  })
  return {
    methods: {
      increase_max_gas_limit: (_target: unknown, _selector: unknown, gasLimit: bigint) =>
        reverting(gasLimit > (last.gasLimit ?? 0n), "gas limit can only increase"),
      increase_tip_caps: (caps: { max_relay_tip: bigint; max_latency_tip: bigint }) =>
        reverting(
          caps.max_relay_tip >= (last.relay ?? 0n) && caps.max_latency_tip >= (last.latency ?? 0n),
          "tip caps can only increase",
        ),
    },
  } as never
}

describe("relaySponsorSteps", () => {
  it("deploys the sponsor for the deployer's admin with caps of zero, then sets the caps and the limits", () => {
    const steps = relaySponsorSteps({ artifact, inputs, limits: [limit] })
    expect(Object.keys(steps)).toEqual([
      RELAY_SPONSOR_STEP,
      "relaySponsor:tipCaps",
      `relaySponsor:gas:${limit.address}:0x4ab2e4ab`,
    ])
    expect(gasLimitStepId(limit)).toBe(`relaySponsor:gas:${limit.address}:0x4ab2e4ab`)
    const deploy = steps[RELAY_SPONSOR_STEP] as ContractStep
    expect(deploy.initializerArgs!(resolver)).toEqual([
      {
        ledger: AztecAddress.fromStringUnsafe(LEDGER),
        admin: ADMIN,
        allowance: TESTNET_RELAY_DEFAULTS.allowance,
        refill_period: TESTNET_RELAY_DEFAULTS.refillPeriod,
      },
      { max_relay_tip: 0n, max_latency_tip: 0n },
    ])
  })

  it("only deploys the sponsor when another account is its admin", () => {
    const admin = `0x${"0d".repeat(32)}`
    const steps = relaySponsorSteps({ artifact, inputs: { ...inputs, admin }, limits: [limit] })
    expect(Object.keys(steps)).toEqual([RELAY_SPONSOR_STEP])
    const [config] = (steps[RELAY_SPONSOR_STEP] as ContractStep).initializerArgs!(resolver) as [
      { admin: AztecAddress },
    ]
    expect(config.admin).toEqual(AztecAddress.fromStringUnsafe(admin))
  })

  it("sets no caps of zero", () => {
    const steps = relaySponsorSteps({
      artifact,
      inputs: { ...inputs, maxRelayTip: 0n, maxLatencyTip: 0n },
      limits: [],
    })
    expect(Object.keys(steps)).toEqual([RELAY_SPONSOR_STEP])
  })
})

describe("gasLimitSet", () => {
  it.each([
    [0n, false],
    [399_999n, false],
    [400_000n, true],
    [500_000n, true],
  ])("with %i set last, is %s", async (gasLimit, set) => {
    expect(await gasLimitSet(sponsor({ gasLimit }), ADMIN, limit)).toBe(set)
  })

  it("throws what is not the sponsor's refusal", async () => {
    const failure = new Error("Assertion failed: caller is not the admin")
    await expect(gasLimitSet(sponsor({}, failure), ADMIN, limit)).rejects.toBe(failure)
  })
})

describe("tipCapsSet", () => {
  const caps = { maxRelayTip: 10n, maxLatencyTip: 5n }

  it.each([
    [{ relay: 0n, latency: 0n }, false],
    [{ relay: 10n, latency: 4n }, false],
    [{ relay: 9n, latency: 5n }, false],
    [{ relay: 10n, latency: 5n }, true],
    [{ relay: 11n, latency: 6n }, true],
  ])("with %o set last, is %s", async (last, set) => {
    expect(await tipCapsSet(sponsor(last), ADMIN, caps)).toBe(set)
  })

  it("asks nothing about a cap of zero", async () => {
    const zero = { maxRelayTip: 0n, maxLatencyTip: 5n }
    expect(await tipCapsSet(sponsor({ relay: 3n, latency: 5n }), ADMIN, zero)).toBe(true)
  })
})
