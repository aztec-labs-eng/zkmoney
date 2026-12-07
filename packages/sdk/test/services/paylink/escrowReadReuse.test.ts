import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { describe, expect, it, vi } from "vitest"
import { DEFAULT_CONTRACTS } from "../../../src/index.js"
import { PaylinkService, type DepositMeta } from "../../../src/services/paylink/PaylinkService.js"
import { derivePaylinkKeys } from "../../../src/services/paylink/escrow/paylinkKeys.js"
import {
  packPaylinkData,
  paylinkTerms,
  type RawPaylinkNote,
} from "../../../src/services/paylink/escrow/paylinkNoteData.js"
import { decodeTransferMeta } from "../../../src/services/token/transferMeta.js"

const NOTE: RawPaylinkNote = {
  hash: new Fr(1n),
  sender_hash: Fr.ZERO,
  data: packPaylinkData(5n, 0n, 2_000_000_000n),
  refundable_until: Fr.ZERO,
  oidc_key_registry: AztecAddress.ZERO,
  vkey_hash: Fr.ZERO,
  token_address: AztecAddress.ZERO,
}
const DEPOSIT: DepositMeta = { from: "0xcreator", meta: [], memo: "lunch" }

/** A service over a PXE that can no longer read the escrow: every read of it fails. */
async function busyService() {
  const busy = () => Promise.reject(new Error("PXE busy"))
  const escrow = {
    address: AztecAddress.ZERO,
    artifact: { functions: [{ name: "claim", parameters: [{ name: "terms" }] }] },
    methods: { sync_note: () => ({ simulate: busy }) },
  }
  const service = new PaylinkService(
    { getPrivateEvents: busy } as never,
    { getAddress: () => AztecAddress.ZERO } as never,
    {} as never,
    { getArtifactForContract: busy } as never,
  )
  vi.spyOn(service, "reconstructPaylinkContract").mockResolvedValue({
    contract: escrow,
    instance: { address: AztecAddress.ZERO },
  } as never)
  const { fallbackKeyHash } = await derivePaylinkKeys({
    secretKey: Fr.random(),
    fallbackSecret: Fr.random(),
  })
  const params = {
    secret: Fr.random(),
    paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
    classId: Fr.random(),
    chainId: 1,
    fallbackKeyHash,
    rollupVersion: 1,
  }
  return { service, escrow, params }
}

describe("a read already made of a link's escrow", () => {
  it("gives the link's view its note and memo", async () => {
    const { service, params } = await busyService()
    const resolved = await service.resolveLink(params as never, undefined, {
      note: NOTE,
      deposit: DEPOSIT,
    })
    expect(resolved).toMatchObject({ memo: "lunch", from: "0xcreator", note: { amount: 5n } })
  })

  it("hands its funding tx on, so the escrow's funding is not checked again", async () => {
    const { service, params } = await busyService()
    const fundingTx = TxHash.fromBigInt(9n).toString()
    await service.resolveLink(params as never, undefined, {
      note: NOTE,
      deposit: DEPOSIT,
      fundingTx,
    })
    const [, funding] = vi.mocked(service.reconstructPaylinkContract).mock.calls[0]!
    expect(funding?.toString()).toBe(fundingTx)
  })

  it("gives a claim its terms and its payout memo", async () => {
    const { service, escrow, params } = await busyService()
    const terms = await service["claimTerms"](escrow as never, params as never, undefined, NOTE)
    expect(terms).toEqual([await paylinkTerms(NOTE)])
    const meta = await service["payoutMeta"](params as never, DEPOSIT)
    expect(decodeTransferMeta(meta)).toMatchObject({ memo: "lunch" })
  })
})
