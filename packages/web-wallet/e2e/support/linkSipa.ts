/**
 * A link SIPA on the sandbox L1: a funder pays the address a fresh key controls, and the link that
 * carries the key is what a browser opens at `/gift#…`.
 */
import { encodeLinkSipaLink, linkSipaAddressOf, type LinkSipaLink } from "@obsidion/sdk"
import { createPublicClient, http, type Address } from "viem"
import { generatePrivateKey } from "viem/accounts"
import { foundry } from "viem/chains"
import { fundSipaAddress, L1_RPC, pinnedDeployment } from "./l1"

/** anvil #0: the sandbox's accepted link funder (`SANDBOX_LINK_FUNDER`). */
const LINK_FUNDER: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"

export interface FundedLinkSipa {
  link: LinkSipaLink
  /** The link's L1 address. */
  address: Address
  /** The wallet path that opens it. */
  path: string
}

/** Fund a new link with `amount` of the fee token. It expires `expiresIn` seconds from the L1 head. */
export async function fundLinkSipa(
  amount: bigint,
  expiresIn = 7 * 24 * 3600,
): Promise<FundedLinkSipa> {
  const { linkSipaFactory } = await pinnedDeployment()
  if (!linkSipaFactory) throw new Error("this deployment has no link SIPA factory")
  const l1 = createPublicClient({ chain: foundry, transport: http(L1_RPC) })
  const { timestamp } = await l1.getBlock({ blockTag: "latest" })
  const link: LinkSipaLink = {
    key: generatePrivateKey(),
    funder: LINK_FUNDER,
    expiry: timestamp + BigInt(expiresIn),
  }
  const address = linkSipaAddressOf(linkSipaFactory as Address, link)
  await fundSipaAddress(address, amount)
  return { link, address, path: `/gift#${encodeLinkSipaLink(link)}` }
}
