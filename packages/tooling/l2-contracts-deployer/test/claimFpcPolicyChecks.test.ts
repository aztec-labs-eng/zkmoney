/**
 * What a deploy refuses before it configures a rail: a leaf that spends the FPC's funds past a
 * user's allowance, a leaf no request can match, terms the contract cannot hold, and a manifest
 * without a contract that a leaf names. `configure` is one-shot, so each is caught here or never.
 */
import { describe, expect, it } from "vitest"
import { zeroAddress } from "viem"
import { Network } from "@obsidion/core/constants"
import { byAddressEntry, bySelfEntry, relayEntry } from "@obsidion/sdk"

import type { ClaimFpcRailSpec } from "../src/claimFpcPolicy.js"
import { CLAIM_FPC_RAILS } from "../src/claimFpcRails.js"
import { TUPLE, buildConfig, migrationFeature, shippedRail, surface } from "./claimFpcHarness.js"

const RELAY_ARGS_SIZES = [16, 32, 64, 128, 256, 512, 1024, 2048]
const L1_TARGET = "0x00000000000000000000000000000000000c0001"
const L1_SELECTOR = 0x12345678
/** Multicall3's checksummed address with the case of its first letter flipped. */
const BAD_CHECKSUM = "0xCA11bde05977b3631167028862bE2a173976CA11"
const ZERO_L2_ADDRESS = `0x${"00".repeat(32)}`

/** The registered rail with `leaves` in place of its own. */
const railWith = (leaves: ClaimFpcRailSpec["leaves"]): ClaimFpcRailSpec => ({
  ...shippedRail("registered"),
  leaves,
})

/** A config of the one rail `spec`. */
const configure = (spec: ClaimFpcRailSpec) => buildConfig({ rails: [spec] })

describe("ClaimFPC leaves a deploy refuses", () => {
  it("opens no function of the relay ledger but its credit, by address", async () => {
    const { relayLedger, relayLedgerArtifact } = await surface()
    const names = relayLedgerArtifact.functions.map((fn) => fn.name)
    // A relay requested from the ledger directly costs the FPC's balance and no allowance.
    expect(names).toEqual(
      expect.arrayContaining(RELAY_ARGS_SIZES.map((size) => `request_relay_${size}_fields`)),
    )
    for (const name of names.filter((candidate) => candidate !== "credit")) {
      const leaf = await byAddressEntry(relayLedger, relayLedgerArtifact, name)
      await expect(configure(railWith(() => [leaf])), name).rejects.toThrow(
        /rail "registered" opens the relay ledger's function/,
      )
    }

    const credit = await byAddressEntry(relayLedger, relayLedgerArtifact, "credit")
    await expect(configure(railWith(() => [credit]))).resolves.toBeDefined()
  }, 60_000)

  it("opens no function of the FPC but the relay forwarders and the gift, by self", async () => {
    const { claimFpcArtifact } = await surface()
    const charged = [...RELAY_ARGS_SIZES.map((size) => `relay_${size}_fields`), "gift_voucher"]
    const names = claimFpcArtifact.functions.map((fn) => fn.name)
    expect(names).toEqual(expect.arrayContaining([...charged, "subscribe", "sponsor", "refuel"]))
    for (const name of names.filter((candidate) => !charged.includes(candidate))) {
      const leaf = await bySelfEntry(claimFpcArtifact, name)
      await expect(configure(railWith(() => [leaf])), name).rejects.toThrow(
        /rail "registered" opens the FPC's function/,
      )
    }

    const gift = await bySelfEntry(claimFpcArtifact, "gift_voucher")
    await expect(configure(railWith(() => [gift]))).resolves.toBeDefined()
  }, 60_000)

  it.each([
    ["target", relayEntry(zeroAddress, L1_SELECTOR, 100_000n)],
    ["selector", relayEntry(L1_TARGET, 0, 100_000n)],
    ["gas cap", relayEntry(L1_TARGET, L1_SELECTOR, 0n)],
  ])("refuses a relay leaf with a zero %s", async (_zero, leaf) => {
    await expect(configure(railWith(() => [leaf]))).rejects.toThrow(
      /rail "registered" has a relay leaf with a zero target, selector or gas cap/,
    )
  })

  it("refuses a relay leaf whose gas cap does not fit a u64", async () => {
    const withCap = (cap: bigint) => railWith(() => [relayEntry(L1_TARGET, L1_SELECTOR, cap)])
    await expect(configure(withCap(1n << 64n))).rejects.toThrow(/gas limit cap that fits u64/)
    await expect(configure(withCap(-1n))).rejects.toThrow(/gas limit cap that fits u64/)
    await expect(configure(withCap((1n << 64n) - 1n))).resolves.toBeDefined()
  })

  it("refuses a rail with more leaves than a policy holds", async () => {
    // Nine leaves are on every rail, so 55 more fill the 64 and one more overflows them.
    const leaves = (count: number) => () =>
      Array.from({ length: count }, (_, index) => relayEntry(L1_TARGET, 1 + index, 100_000n))
    await expect(configure(railWith(leaves(56)))).rejects.toThrow(
      /rail "registered" has 65 leaves, and a rail holds at most 64/,
    )
    await expect(configure(railWith(leaves(55)))).resolves.toBeDefined()
  })
})

describe("ClaimFPC rails a deploy refuses", () => {
  it.each([
    "allowance",
    "maxAztecPerGas",
    "maxPriorityAztecPerGas",
    "maxRelayTip",
    "maxLatencyTip",
  ] as const)("refuses a rail whose %s does not fit a u128", async (term) => {
    const withTerm = (value: bigint) => ({ ...shippedRail("registered"), [term]: value })
    const refusal = new RegExp(`rail "registered" has a ${term} that does not fit a u128`)
    await expect(configure(withTerm(1n << 128n))).rejects.toThrow(refusal)
    await expect(configure(withTerm(-1n))).rejects.toThrow(refusal)
    await expect(configure(withTerm((1n << 128n) - 1n))).resolves.toBeDefined()
  })

  it("refuses a rail whose refill period does not fit a u64", async () => {
    const withPeriod = (refillPeriod: bigint) => ({ ...shippedRail("registered"), refillPeriod })
    const refusal = /rail "registered" has a refillPeriod that does not fit a u64/
    await expect(configure(withPeriod(1n << 64n))).rejects.toThrow(refusal)
    await expect(configure(withPeriod(-1n))).rejects.toThrow(refusal)
    await expect(configure(withPeriod((1n << 64n) - 1n))).resolves.toBeDefined()
  })

  it("refuses a rail with no gate that refills", async () => {
    // The contract gifts only onto a rail that never refills: with a refill, one gifted note would
    // grow into the rail's whole allowance in a stranger's hands.
    const voucher = shippedRail("voucher")
    await expect(configure({ ...voucher, refillPeriod: 86_400n })).rejects.toThrow(
      /rail "voucher" has no gate, so it must never refill/,
    )
    await expect(configure(voucher)).resolves.toBeDefined()
  })

  it("refuses two rails of one name", async () => {
    const rails = [shippedRail("registered"), { ...shippedRail("voucher"), name: "registered" }]
    await expect(buildConfig({ rails })).rejects.toThrow(
      /duplicate ClaimFPC rail name "registered"/,
    )
  })

  it("refuses more rails than the contract holds", async () => {
    const rails = [...CLAIM_FPC_RAILS, { ...shippedRail("voucher"), name: "second-voucher" }]
    await expect(buildConfig({ rails })).rejects.toThrow(/carries 1\.\.4 rails, got 5/)
  })
})

describe("ClaimFPC manifest inputs a deploy refuses", () => {
  it.each([
    ["registrationSIPAFactory", "registrationSIPAFactory"],
    ["depositSIPAFactory", "depositSIPAFactory"],
    ["addPasskeySIPAFactory", "addPasskeySIPAFactory"],
    ["entryPoint", "entryPoint"],
    ["oxideWithdrawer", "oxideWithdrawer"],
    ["fpcFunderFeePool", "fees.fpcFunderFeePool"],
    ["relayFunder", "relayFunder"],
  ] as const)("refuses a manifest without a usable %s, naming %s", async (field, named) => {
    for (const value of [undefined, "", "0x1234", zeroAddress, BAD_CHECKSUM, 5]) {
      await expect(surface({ ...TUPLE, [field]: value } as never), String(value)).rejects.toThrow(
        `oxide manifest carries no usable ${named}, which a ClaimFPC rail names`,
      )
    }
  })

  it("does not take a bridge's own funder for the FeePool's", async () => {
    // The tuple's `fpcFunder` is a bridge's funder, which has no `depositAsFeeJuice`.
    const bridgeFunderOnly = {
      ...TUPLE,
      fpcFunderFeePool: undefined,
      fpcFunder: TUPLE.fpcFunderFeePool,
    }
    await expect(surface(bridgeFunderOnly)).rejects.toThrow(
      "oxide manifest carries no usable fees.fpcFunderFeePool, which a ClaimFPC rail names",
    )
  })

  it("refuses a manifest without a usable relay ledger, naming it", async () => {
    const aboveTheFieldModulus = `0x${"ff".repeat(32)}`
    for (const value of [undefined, "", TUPLE.entryPoint, ZERO_L2_ADDRESS, aboveTheFieldModulus]) {
      await expect(surface({ ...TUPLE, relayLedger: value }), String(value)).rejects.toThrow(
        "oxide manifest carries no usable relayLedger, which a ClaimFPC rail names",
      )
    }
  })

  it("refuses a migration feature without a usable source portal, naming the feature", async () => {
    for (const value of [undefined, "0x1234", zeroAddress, BAD_CHECKSUM, true]) {
      await expect(
        surface({ ...TUPLE, features: [migrationFeature("fea-migdai", value)] }),
        String(value),
      ).rejects.toThrow(
        "oxide manifest carries no usable features.fea-migdai.variables.sourcePortal, " +
          "which a ClaimFPC rail names",
      )
    }
  })

  it("refuses a mainnet manifest whose EntryPoint the wallet does not use", async () => {
    // On mainnet the wallet sends user operations to the canonical v0.8 EntryPoint only.
    const canonical = "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108"
    await expect(surface(TUPLE, Network.MAINNET)).rejects.toThrow(
      `oxide manifest names EntryPoint ${TUPLE.entryPoint}, but the wallet sends user ` +
        `operations to ${canonical} on mainnet`,
    )

    const mainnet = await surface(
      { ...TUPLE, entryPoint: canonical.toLowerCase() },
      Network.MAINNET,
    )
    expect(mainnet.l1.entryPoint).toBe(canonical.toLowerCase())
    expect((await surface(TUPLE, Network.TESTNET)).l1.entryPoint).toBe(TUPLE.entryPoint)
  })
})
