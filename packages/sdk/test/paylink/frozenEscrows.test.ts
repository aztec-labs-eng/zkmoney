/**
 * A frozen portal refunds an open payment link's notes to its creator under the escrow's fallback
 * key. Pure key derivation over the real escrow artifact; no PXE, no node.
 */
import { describe, expect, it, vi } from "vitest"
import { readFileSync } from "fs"
import { resolve } from "path"
import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import {
  CompleteAddress,
  getContractClassFromArtifact,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import { deriveRefundOwnerAddress } from "@oxide/oxide-lib/refund_authorization.js"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"
import { PaylinkService, type CreatedPaylinkParams } from "../../src/services/PaylinkService.js"
import {
  discoverFrozenEscrows,
  paylinkRefundOwner,
} from "../../src/services/paylink/frozenEscrows.js"
import {
  deriveDeterministicPaylinkKeys,
  derivePaylinkKeys,
} from "../../src/services/paylink/paylinkKeys.js"
import { decodeTransferMeta } from "../../src/services/transferMeta.js"
import type { ScannedTransferEvent } from "../../src/services/transferEventSource.js"

const ARTIFACT = loadContractArtifact(
  JSON.parse(
    readFileSync(
      resolve(
        __dirname,
        "../../../contracts/src/artifacts/target/paylink_direct/paylink_direct-PaylinkDirect.json",
      ),
      "utf-8",
    ),
  ) as NoirCompiledContract,
)
const escrowOf = (keys: {
  publicKeys: Awaited<ReturnType<typeof derivePaylinkKeys>>["publicKeys"]
}) =>
  getContractInstanceFromInstantiationParams(ARTIFACT, {
    salt: new Fr(0n),
    publicKeys: keys.publicKeys,
  })

describe("paylinkRefundOwner", () => {
  it("authorizes with the creator's fallback key, under the escrow's own address", async () => {
    const keys = await deriveDeterministicPaylinkKeys(
      Fr.random(),
      20_000,
      0,
      DEFAULT_CONTRACTS.paylinkDirect,
    )
    const escrow = await escrowOf(keys)
    const owner = await paylinkRefundOwner(escrow, keys, keys.fallbackSecret!)
    expect(owner.authorizer.kind).toBe("fallbackKey")
    expect((await deriveRefundOwnerAddress(owner)).equals(escrow.address)).toBe(true)
    await expect(paylinkRefundOwner(escrow, keys, Fr.random())).rejects.toThrow(
      "The fallback secret does not derive the payment link's fallback key",
    )
  })
})

describe("discoverFrozenEscrows", () => {
  async function fixture() {
    const creator = (await CompleteAddress.fromSecretKeyAndPartialAddress(Fr.random(), Fr.random()))
      .address
    const service = new PaylinkService(
      { getNodeIdentity: async () => ({ l1ChainId: 31337, rollupVersion: 1 }) } as never,
      { getAddress: () => creator } as never,
      null as never,
      {
        getArtifactForContract: async () => ARTIFACT,
        getKnownClassIds: async () => [
          (await getContractClassFromArtifact(ARTIFACT)).id.toString(),
        ],
      } as never,
    )
    const masterSecret = Fr.random()
    const reconstructPaylinkContract = vi.fn(async (link: CreatedPaylinkParams) => {
      const keys = await derivePaylinkKeys({
        secretKey: link.secret,
        fallbackKeyHash: link.fallbackKeyHash,
      })
      return {
        contract: null as never,
        instance: await escrowOf(keys),
        keys,
        depositTxHash: TxHash.random(),
      }
    })
    const lane = async (n: number, from = creator.toString()): Promise<ScannedTransferEvent> => {
      const keys = await deriveDeterministicPaylinkKeys(
        masterSecret,
        20_000,
        n,
        DEFAULT_CONTRACTS.paylinkDirect,
      )
      return {
        txHash: `0x${n}`,
        from,
        to: (await escrowOf(keys)).address.toString(),
        amount: "1000000",
        blockNumber: 7,
        ...decodeTransferMeta(
          service.depositMeta(DEFAULT_CONTRACTS.paylinkDirect, { paylinkKeys: keys }),
        ),
      }
    }
    const discover = (events: ScannedTransferEvent[], hints: CreatedPaylinkParams[] = []) =>
      discoverFrozenEscrows({
        paylinkService: {
          recoverPaylinkFromTransfer: service.recoverPaylinkFromTransfer.bind(service),
          reconstructPaylinkContract,
        } as never,
        events: { headBlock: async () => 9, listIncoming: async () => events },
        account: creator,
        masterSecret,
        hints,
      })
    return { creator, discover, lane, reconstructPaylinkContract }
  }

  it("finds the account's links from its funding transfers and from hints, each escrow once", async () => {
    const { discover, lane, reconstructPaylinkContract } = await fixture()
    const own = await lane(0)
    const recovered = await discover([own])
    // A bring-your-own-keys link announces no lane; its row is the hint.
    const byo = await derivePaylinkKeys({ secretKey: Fr.random(), fallbackSecret: Fr.random() })
    const hint = {
      secret: byo.secretKey,
      fallbackKeyHash: byo.fallbackKeyHash,
      fallbackSecret: byo.fallbackSecret!,
    } as CreatedPaylinkParams
    reconstructPaylinkContract.mockClear()
    const escrows = await discover([own, await lane(1, Fr.random().toString())], [hint])
    expect(escrows.map((e) => e.owner.address.toString())).toEqual([
      recovered[0]!.owner.address.toString(),
      (await escrowOf(byo)).address.toString(),
    ])
    expect(reconstructPaylinkContract).toHaveBeenCalledTimes(2)
    // A row for a link its lane already found is not rebuilt again.
    reconstructPaylinkContract.mockClear()
    await discover(
      [own],
      [
        {
          ...hint,
          secret: own.paylinkCreated!.secret,
          fallbackKeyHash: own.paylinkCreated!.fallbackKeyHash,
          classId: (await getContractClassFromArtifact(ARTIFACT)).id,
        },
      ],
    )
    expect(reconstructPaylinkContract).toHaveBeenCalledTimes(1)
  })

  it("keeps two links that share a secret but not a fallback key as two escrows", async () => {
    const { discover } = await fixture()
    const secretKey = Fr.random()
    const hints = await Promise.all(
      [Fr.random(), Fr.random()].map(async (fallbackSecret) => {
        const keys = await derivePaylinkKeys({ secretKey, fallbackSecret })
        return {
          secret: secretKey,
          fallbackKeyHash: keys.fallbackKeyHash,
          fallbackSecret,
          classId: (await escrowOf(keys)).currentContractClassId,
        } as CreatedPaylinkParams
      }),
    )
    expect(new Set((await discover([], hints)).map((e) => e.owner.address.toString())).size).toBe(2)
  })

  it("spends each frozen note with the transaction that created it, not the link's deposit", async () => {
    const { discover, lane } = await fixture()
    const [escrow] = await discover([await lane(0)])
    // Another transfer to the escrow before the freeze.
    const later = TxHash.random()
    const metadata = await escrow!.resolveSpendMetadata({
      owner: escrow!.owner.address,
      creationTxHash: later,
    } as never)
    expect(metadata.creationTxHash.equals(later)).toBe(true)
  })

  it("throws when a link the account created does not rebuild its escrow", async () => {
    const { discover, lane } = await fixture()
    const own = await lane(0)
    await expect(discover([{ ...own, to: (await lane(1)).to }])).rejects.toThrow(
      "A payment link the account created does not rebuild its escrow",
    )
  })
})
