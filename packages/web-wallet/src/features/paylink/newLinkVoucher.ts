import type { QueryFactory } from "@obsidion/front-core"
import { voucherAvailable, type VoucherSession } from "./sponsoredPaylink"

/** Whether a link created now can carry a voucher, read again when a first reader opens. */
export const newLinkVoucher = (query: QueryFactory, session: VoucherSession) =>
  query<[], boolean>("newLinkVoucher", { load: () => voucherAvailable({ session }), stale: 0 })()
