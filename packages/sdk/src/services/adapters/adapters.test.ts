/**
 * Sandbox-free compatibility: every escrow and ClaimFPC adapter builds calls that encode against
 * the artifact of the generation it serves — this build's own compile for the current interface
 * ids, the vendored compile for the retired ones. Arity, struct shapes and array lengths are all
 * checked by the ABI encoder, so a source change that moves a signature fails here first.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { Contract } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import type { ContractArtifact, FunctionAbi } from "@aztec/stdlib/abi"
import { encodeArguments, getFunctionArtifactByName } from "@aztec/stdlib/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { EthAddress } from "@aztec/foundation/eth-address"
import {
  CURRENT_INTERFACE_IDS,
  DEFAULT_CONTRACTS,
  SUPPORTED_INTERFACE_IDS,
} from "@obsidion/core/constants"
import {
  getHardcodedArtifact,
  getVendoredArtifact,
  registerVendoredArtifacts,
  resetVendoredArtifacts,
  vendoredVersions,
} from "@obsidion/contracts"
import { VENDORED_ARTIFACTS } from "@obsidion/contracts/vendored"
import type { ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { CLAIM_FPC_ADAPTERS, claimFpcAdapter } from "./claimFpc.js"
import { PAYLINK_ESCROW_ADAPTERS, paylinkEscrowAdapter, refundPhase } from "./paylinkEscrow.js"

const FAMILY_BY_FLAVOR = {
  "paylink-direct": "paylinkDirect",
  "paylink-email": "paylinkEmail",
} as const

/** The artifact for an interface id: the build's own for a current id, else the vendored one. */
async function artifactFor(
  family: "paylinkDirect" | "paylinkEmail" | "claimFpc",
  interfaceId: string,
): Promise<ContractArtifact> {
  if (CURRENT_INTERFACE_IDS[family] === interfaceId) {
    return getHardcodedArtifact(DEFAULT_CONTRACTS[family])
  }
  const hit = vendoredVersions().find((v) => v.family === family && v.interfaceId === interfaceId)
  if (!hit) throw new Error(`no vendored artifact for ${family} ${interfaceId}`)
  return (await getVendoredArtifact(hit.classId))!
}

/** The ABI entry and args an interaction was built with; encoding proves they fit. */
function encodes(interaction: ContractFunctionInteraction): FunctionAbi {
  const { functionDao, args } = interaction as unknown as {
    functionDao: FunctionAbi
    args: unknown[]
  }
  expect(args).toHaveLength(functionDao.parameters.length)
  expect(() => encodeArguments(functionDao, args)).not.toThrow()
  return functionDao
}

const arrayLength = (abi: FunctionAbi, name: string): number => {
  const p = abi.parameters.find((x) => x.name === name)!
  return (p.type as { length: number }).length
}

const stubWallet = {} as never
let address: AztecAddress
let user: AztecAddress

beforeAll(async () => {
  address = await AztecAddress.random()
  user = await AztecAddress.random()
  resetVendoredArtifacts()
  registerVendoredArtifacts(VENDORED_ARTIFACTS)
})

describe("paylink escrow adapters", () => {
  it("cover every supported interface id of both flavors", () => {
    expect(Object.keys(PAYLINK_ESCROW_ADAPTERS).sort()).toEqual(
      [...SUPPORTED_INTERFACE_IDS.paylinkDirect, ...SUPPORTED_INTERFACE_IDS.paylinkEmail].sort(),
    )
  })

  for (const interfaceId of Object.keys(PAYLINK_ESCROW_ADAPTERS)) {
    const flavor = interfaceId.replace(/-v\d+$/, "") as keyof typeof FAMILY_BY_FLAVOR
    const family = FAMILY_BY_FLAVOR[flavor]

    describe(interfaceId, () => {
      it("builds claim, refund and L1 claim that encode against its artifact", async () => {
        const artifact = await artifactFor(family, interfaceId)
        const escrow = Contract.at(address, artifact, stubWallet)
        const adapter = paylinkEscrowAdapter(interfaceId)

        const claimAbi = getFunctionArtifactByName(artifact, "claim")
        const email =
          family === "paylinkEmail"
            ? {
                vkey: Array.from({ length: arrayLength(claimAbi, "zkjwt_vkey") }, () => Fr.ZERO),
                proof: Array.from({ length: arrayLength(claimAbi, "zkjwt_proof") }, () => Fr.ZERO),
                emailHash: Fr.ZERO,
                preEmailHash: Fr.ZERO,
                audHash: Fr.ZERO,
                iat: Fr.ZERO,
                jwkId: Fr.ZERO,
                hIss: Fr.ZERO,
              }
            : undefined
        expect(
          encodes(adapter.claim(escrow, { recipient: user, authwitNonce: Fr.random(), email }))
            .name,
        ).toBe("claim")

        for (const phase of ["before-claimable", "after-claimable"] as const) {
          const refund = encodes(
            adapter.refund(escrow, { sender: user, authwitNonce: Fr.random(), phase }),
          )
          expect(refund.name).toMatch(/^refund/)
        }
        if (adapter.refundNeedsPhase) {
          expect(() => adapter.refund(escrow, { sender: user, authwitNonce: Fr.ZERO })).toThrow()
        }

        // Positional args as `paylinkL1ClaimArgs` builds them: the email flavor leads with the zkJWT.
        const l1Abi = artifact.functions.find((f) => f.name === "claim_to_l1")
        expect(adapter.claimToL1 !== undefined).toBe(l1Abi !== undefined)
        if (adapter.claimToL1 && l1Abi) {
          const emailLead =
            family === "paylinkEmail"
              ? [
                  Array.from({ length: arrayLength(l1Abi, "zkjwt_vkey") }, () => Fr.ZERO),
                  Array.from({ length: arrayLength(l1Abi, "zkjwt_proof") }, () => Fr.ZERO),
                  ...Array.from({ length: 6 }, () => Fr.ZERO),
                ]
              : []
          expect(
            encodes(adapter.claimToL1(escrow, [...emailLead, EthAddress.random(), 0n, 0n])).name,
          ).toBe("claim_to_l1")
        }
      })

      it("fills the note fields its sync_note lacks", async () => {
        const artifact = await artifactFor(family, interfaceId)
        const returned = getFunctionArtifactByName(artifact, "sync_note").returnTypes[0] as {
          fields?: { name: string }[]
        }
        const raw = Object.fromEntries((returned.fields ?? []).map((f) => [f.name, Fr.ZERO]))
        const view = paylinkEscrowAdapter(interfaceId).noteView(raw)
        for (const field of ["data", "refundable_until", "memo"]) expect(view).toHaveProperty(field)
      })
    })
  }

  it("names the refund branch from chain time against the claim window", () => {
    expect(refundPhase({ claimableFrom: 100 }, 99)).toBe("before-claimable")
    expect(refundPhase({ claimableFrom: 100 }, 100)).toBe("after-claimable")
  })
})

describe("ClaimFPC adapters", () => {
  it("cover every supported interface id", () => {
    expect(Object.keys(CLAIM_FPC_ADAPTERS).sort()).toEqual(
      [...SUPPORTED_INTERFACE_IDS.claimFpc].sort(),
    )
  })

  for (const interfaceId of Object.keys(CLAIM_FPC_ADAPTERS)) {
    it(`${interfaceId}: entrypoint and subscription args match the artifact`, async () => {
      const artifact = await artifactFor("claimFpc", interfaceId)
      const adapter = claimFpcAdapter(interfaceId)
      const fpc = Contract.at(address, artifact, stubWallet)

      for (const fn of ["has_subscription", "get_subscription_uses"]) {
        expect(encodes(fpc.methods[fn]!(...adapter.subscriptionArgs(user, 1))).name).toBe(fn)
      }
      // The entrypoints take the rail id ahead of the batch: the batch fields are the rest.
      const hasSubscribe = artifact.functions.some((f) => f.name === "subscribe")
      expect(adapter.subscribes).toBe(hasSubscribe)
      for (const fn of hasSubscribe ? ["sponsor", "subscribe"] : ["sponsor"]) {
        const abi = getFunctionArtifactByName(artifact, fn)
        const railParams = abi.parameters.filter((p) => p.name === "rail_id").length
        expect(adapter.entrypointArgs(1), fn).toHaveLength(railParams)
        expect(abi.parameters[0]!.name === "rail_id").toBe(railParams === 1)
      }
    })
  }
})
