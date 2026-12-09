import type { QueryState } from "@obsidion/front-core/headless"

/** Whether a link created now carries a voucher, once this screen's own read answers. */
export const selectNewLinkVoucher = (read: QueryState<boolean>) =>
  read.status === "ready" && !read.refreshing ? read.value : undefined
