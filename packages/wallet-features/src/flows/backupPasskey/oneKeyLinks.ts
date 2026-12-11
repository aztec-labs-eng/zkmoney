/**
 * The paylinks a one-key account made, which a move off it takes back first: a backup add's, and
 * the previous account's move from a session that already switched.
 */
import {
  backupLinks,
  FUNDING_STATUS,
  loadRecords,
  operationIndex,
  withOperation,
  type Page,
  type Session,
} from "@obsidion/front-core/headless"
import type { ObsidionAccount } from "@obsidion/sdk"
import { l2TokenService } from "../../token/l2TokenService"
import type { SponsoredPaylinkDeps } from "../paylink/sponsoredPaylink"
import type { SponsoredSendPage } from "./sponsoredSends"

/**
 * The open paylinks `account` made on `network`, from this device's links, and what holds a move
 * off it instead. `token` is Main Account's, which their refunds land in.
 */
export async function openLinksOf(
  session: Pick<Session, "paylinks" | "operations"> & { page: Pick<Page, "now"> },
  opts: { account: string; network: string | undefined; token: string },
) {
  const { paylinks, operations } = session
  const [links, ops] = await Promise.all([loadRecords(paylinks.view), loadRecords(operations.view)])
  const index = operationIndex(ops)
  return backupLinks(links, (link) => FUNDING_STATUS[withOperation(link, index).funding], {
    ...opts,
    nowSec: Math.floor(session.page.now() / 1000),
  })
}

/** Who pays a paylink call in place of the session: only a link's creator can take it back. */
export type LinkPayer = Required<
  Pick<SponsoredPaylinkDeps, "account" | "tokenService" | "teeSigner">
>

/** `account` as a paylink call's payer, in `token` with the token's co-signer. */
export async function linkPayer(
  page: SponsoredSendPage,
  account: ObsidionAccount,
  token: string,
): Promise<LinkPayer> {
  const [tokenService, teeSigner] = await Promise.all([
    l2TokenService(page, account, token),
    page.chain.teeSignerOfToken(token),
  ])
  tokenService.setTeeSigner(teeSigner)
  return { account, tokenService, teeSigner }
}
