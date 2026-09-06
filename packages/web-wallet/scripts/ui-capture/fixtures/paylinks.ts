import * as actual from "../../../src/features/paylink/sponsoredPaylink"
import { decodePaylinkInline, encodePaylinkInline } from "@obsidion/sdk"
import { TransactionStorage, type PaylinkTransaction } from "@obsidion/front-core"
import { PaylinkActionEnum } from "@obsidion/core/constants"
import { webStorage } from "../../../src/platform/storage/WebStorageAdapter"
import { TOKEN_INFO, field } from "./data"
import { parseUnits } from "viem"
import { demoClaimFragments } from "../../../src/dev/demoFixtures"
import { fixtureState, operation, pause } from "./control"
export * from "../../../src/features/paylink/sponsoredPaylink"

export const voucherAvailable: typeof actual.voucherAvailable = async (deps) => {
  if (!fixtureState()) return actual.voucherAvailable(deps)
  await pause(300)
  return fixtureState() !== "no-voucher"
}
export const createSponsoredLink: typeof actual.createSponsoredLink = async (...args) => {
  if (!fixtureState()) return actual.createSponsoredLink(...args)
  const [deps, amount, onStage, opts] = args
  onStage?.("building")
  await operation("paylink-create", onStage, true)
  const fragments = demoClaimFragments()
  const params = decodePaylinkInline(opts?.email ? fragments.email : fragments.direct)
  const fragment = encodePaylinkInline({ ...params, amount: parseUnits(amount, 18), ...(opts?.email ? { email: opts.email } : {}) })
  const link = { ...actual.decodeLink(fragment), memo: opts?.memo }
  const store = TransactionStorage.get(webStorage)
  const id = `capture-paylink-${Date.now()}`
  await store.addPreSubmitPaylinkTransaction(id, id, {
    action: PaylinkActionEnum.PAY, flavor: link.flavor,
    token: { ...TOKEN_INFO, amount: Number(amount), price: 1, logo: "" },
    obsidionAccountAddress: deps.account.getAddress().toString(), tokenAddress: TOKEN_INFO.address,
    payToEmailSecret: params.secret.toString(), partialAddress: params.initHash.toString(), paylink: link.url, memo: opts?.memo,
  })
  await store.updateTransaction((tx) => tx.queueId === id, (tx) => {
    const row = tx as PaylinkTransaction
    row.status = "success"; row.txHash = params.txHash; row.queueId = undefined; row.detailedStatus = undefined
    row.taggingSecret = field("1d")
    row.fromClaimable = Math.floor(Date.now() / 1000) + 300
    row.untilClaimable = Math.floor(Date.now() / 1000) + (opts?.expiryDays ?? 30) * 86_400
    row.refundableUntil = row.untilClaimable
  })
  return link
}
export const claimSponsoredLink: typeof actual.claimSponsoredLink = async (...args) => {
  if (!fixtureState()) return actual.claimSponsoredLink(...args)
  const [, , onStage] = args
  onStage?.("building")
  await operation("paylink-claim", onStage, true)
}
export const recoverSponsoredLink: typeof actual.recoverSponsoredLink = async (...args) => {
  if (!fixtureState()) return actual.recoverSponsoredLink(...args)
  const [, , onStage] = args
  onStage?.("building")
  await operation("paylink-recover", onStage, true)
  const params = decodePaylinkInline(args[1])
  await actual.markCreateRowRefunded(params.secret.toString(), actual.decodeLink(args[1]).flavor, args[0].account.getAddress().toString())
}
export const viewLink: typeof actual.viewLink = async (...args) => {
  if (!fixtureState()) return actual.viewLink(...args)
  if (fixtureState() === "loading") await new Promise<void>(() => {})
  await pause()
  return { ...actual.decodeLink(args[1]), status: fixtureState() === "claimed" ? "claimed" : "unclaimed", memo: "Dinner and groceries for the weekend, including the train tickets home." }
}
