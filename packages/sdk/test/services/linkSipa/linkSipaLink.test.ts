import { describe, expect, it } from "vitest"
import { decodeFunctionData, getAddress, verifyMessage, zeroHash } from "viem"
import { privateKeyToAddress } from "viem/accounts"
import {
  LinkSIPAFactoryAbi,
  LinkSipaAction,
  linkSipaClaimDigest,
} from "@obsidion/l1-contracts/link_sipa.js"
import {
  decodeLinkSipaLink,
  encodeLinkSipaLink,
  linkSipaAddressOf,
  linkSipaTransferOperation,
  type LinkSipaLink,
} from "../../../src/services/linkSipa/linkSipaLink.js"
import {
  encodeLinkFragment,
  LINK_SEED_BYTES,
  LinkKind,
} from "../../../src/services/paylink/link/linkLocator.js"

const link: LinkSipaLink = {
  key: `0x${"11".repeat(32)}`,
  funder: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  expiry: 1_900_000_000n,
}
const factory = getAddress("0x34b40ba116d5dec75548a9e9a8f15411461e8c70")
const token = getAddress("0xf5059a5d33d5853360d16c683c16e67980206f36")
const target = getAddress("0x00000000000000000000000000000000000000aa")

describe("a link SIPA link", () => {
  it("round-trips its key, funder and expiry through the fragment", () => {
    expect(decodeLinkSipaLink(encodeLinkSipaLink(link))).toEqual(link)
  })

  it.each([
    ["an empty fragment", ""],
    ["a short paylink", encodeLinkFragment(LinkKind.Paylink, new Uint8Array(LINK_SEED_BYTES))],
    ["another version", `Ag${encodeLinkSipaLink(link).slice(2)}`],
    ["a truncated link", encodeLinkSipaLink(link).slice(0, -4)],
    ["text that is not base64url", "not a link!"],
  ])("reads %s as no link", (_, fragment) => {
    expect(decodeLinkSipaLink(fragment)).toBeUndefined()
  })

  it("builds a claim the link's key signed for the whole balance, for the factory to run", async () => {
    const operation = await linkSipaTransferOperation({
      factory,
      chainId: 31337n,
      link,
      token,
      target,
    })
    expect(operation.target.toString().toLowerCase()).toBe(factory.toLowerCase())
    const { functionName, args } = decodeFunctionData({
      abi: LinkSIPAFactoryAbi,
      data: `0x${operation.calldata.toString("hex")}`,
    })
    expect(functionName).toBe("deployAndClaim")
    const [linkArgs, claim, signature] = args as [
      { linkKey: string; funder: string; expiry: bigint },
      Parameters<typeof linkSipaClaimDigest>[2],
      `0x${string}`,
    ]
    expect(linkArgs).toEqual({
      linkKey: privateKeyToAddress(link.key),
      funder: link.funder,
      expiry: link.expiry,
    })
    expect(claim).toEqual({
      token,
      action: LinkSipaAction.Transfer,
      target,
      recipientCommitment: zeroHash,
      relayerTip: 0n,
    })
    expect(
      await verifyMessage({
        address: privateKeyToAddress(link.key),
        message: { raw: linkSipaClaimDigest(linkSipaAddressOf(factory, link), 31337n, claim) },
        signature,
      }),
    ).toBe(true)
  })
})
