/** The config and address a deploy gives a new ClaimFPC. Nothing in them can change after the deploy. */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { DEPLOY_AND_SWEEP_SELECTOR } from "@obsidion/l1-contracts/sipa_factory.js"
import { numberToHex } from "viem"
import { describe, expect, it } from "vitest"

import {
  claimFpcConfigHash,
  parseClaimFpcConfig,
  railByName,
} from "../../../src/feePaymentMethod/claimFpc/claimFpcConfig.js"
import {
  buildClaimFpcConfig,
  planClaimFpc,
  type ClaimFpcDeployment,
} from "../../../src/feePaymentMethod/claimFpc/claimFpcDeployConfig.js"
import { gateSelector } from "../../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"
import { RAIL_REGISTERED, RAIL_VOUCHER } from "../../../src/feePaymentMethod/claimFpc/rails.js"

const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)
const address = (value: number) => numberToHex(value, { size: 20 })

const DEPLOYMENT: ClaimFpcDeployment = {
  chainId: 1,
  nameRegistry: address(1),
  accountFactory: address(2),
  accountImplementation: address(3),
  namePortal: address(4),
  registrationSIPAFactory: address(5),
  relayLedger: numberToHex(6, { size: 32 }),
  domainOwnerPubKey: `0x04${"11".repeat(64)}`,
  namePortalRecipient: numberToHex(7, { size: 32 }),
  migrationClaimDeadline: 1_794_082_763n,
}
const { config, rails } = parseClaimFpcConfig(await buildClaimFpcConfig(artifact, DEPLOYMENT))

describe("buildClaimFpcConfig", () => {
  it("binds the deployment's own contracts", () => {
    expect({
      factory: config.factory_address.toBigInt(),
      implementation: config.implementation_address.toBigInt(),
      portal: config.name_portal_address.toBigInt(),
      recipient: config.name_portal_recipient.toBigInt(),
      deadline: config.migration_claim_deadline,
      ledger: config.relay_ledger.toBigInt(),
    }).toEqual({
      factory: 2n,
      implementation: 3n,
      portal: 4n,
      recipient: 7n,
      deadline: DEPLOYMENT.migrationClaimDeadline,
      ledger: 6n,
    })
  })

  it("binds the claims of its own registry on its own chain", async () => {
    const separator = async (change: Partial<ClaimFpcDeployment>) =>
      (await buildClaimFpcConfig(artifact, { ...DEPLOYMENT, ...change })).registryDomainSeparator
    const own = await separator({})
    expect(await separator({ chainId: 11_155_111 })).not.toBe(own)
    expect(await separator({ nameRegistry: address(9) })).not.toBe(own)
  })

  it("points each rail at its gate's function", async () => {
    for (const { railId, gate } of rails) {
      expect(config.rails[railId]!.gate_selector).toEqual(
        (await gateSelector(artifact, gate)).toField(),
      )
    }
  })
})

describe("planClaimFpc", () => {
  it("commits the address to the config it publishes", async () => {
    const plan = await planClaimFpc(artifact, DEPLOYMENT, new Fr(1n))
    const published = await claimFpcConfigHash(artifact, parseClaimFpcConfig(plan.config).config)
    expect(plan.instance.immutablesHash).toEqual(published)
    expect(plan.configHash).toEqual(published)
  })

  it("moves the address with any contract it binds, and with the salt", async () => {
    const at = async (change: Partial<ClaimFpcDeployment>, salt: bigint) =>
      (await planClaimFpc(artifact, { ...DEPLOYMENT, ...change }, new Fr(salt))).instance.address
    const own = await at({}, 1n)
    expect(await at({}, 1n)).toEqual(own)
    expect(await at({ namePortal: address(9) }, 1n)).not.toEqual(own)
    expect(await at({}, 2n)).not.toEqual(own)
  })
})

describe("the shipped rails", () => {
  it("relay only the sweep of a paid sign-up on every rail that a NameClaim opens", () => {
    // The domain owner signs a claim before the user pays, and a relayer keeps its tip.
    const opened = rails.filter(({ gate }) => gate === "nameClaim")
    expect(opened.length).toBeGreaterThan(0)
    for (const { relay } of opened) {
      expect(relay).toEqual({
        target: DEPLOYMENT.registrationSIPAFactory,
        selector: DEPLOY_AND_SWEEP_SELECTOR,
      })
    }
  })

  it("keep a sign-up off what the other rails need, and refundable within six hours", () => {
    // Sign-ups are free to fake, and every rail draws on one relay balance.
    const [signUps, others] = [true, false].map((opened) =>
      rails.filter(({ gate }) => (gate === "nameClaim") === opened),
    ) as [typeof rails, typeof rails]
    const largest = others.reduce(
      (most, { allowance }) => (allowance > most ? allowance : most),
      0n,
    )
    for (const { minRelayBalance, maxRelayLifetime, maxL2Fee, allowance } of signUps) {
      expect(minRelayBalance).toBeGreaterThan(largest)
      expect(maxRelayLifetime).toBeLessThanOrEqual(6n * 3_600n)
      expect(maxL2Fee).toBeLessThan(allowance)
    }
    for (const { minRelayBalance } of others) expect(minRelayBalance).toBe(0n)
  })

  it("never refill a rail that no gate guards", () => {
    // The contract gifts a note only onto such a rail.
    const ungated = rails.filter(({ gate }) => gate === "none")
    expect(ungated.length).toBeGreaterThan(0)
    for (const { refillPeriod } of ungated) expect(refillPeriod).toBe(0n)
  })

  it("let a registered user gift a voucher", () => {
    // The contract refuses a gift from a rail that limits its relays, and one above the allowance.
    const registered = railByName(rails, RAIL_REGISTERED)
    expect(registered.relay).toBeUndefined()
    expect(railByName(rails, RAIL_VOUCHER).allowance).toBeLessThan(registered.allowance)
  })
})
