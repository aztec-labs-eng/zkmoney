import type { QueryState } from "@obsidion/front-core/headless"

export const selectNewLinkVoucher = (read: QueryState<boolean>) =>
  read.status === "ready" && !read.refreshing ? read.value : undefined
