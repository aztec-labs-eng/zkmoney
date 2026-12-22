import type { SipaDeposit } from "./sipaDeposits"

export const mayBeBridgedIn = (record: Pick<SipaDeposit, "intent" | "direct">) =>
  !record.intent && !record.direct

export const fundingUnread = (
  record: Pick<SipaDeposit, "intent" | "direct" | "funding">,
  readsFills: boolean,
) => readsFills && mayBeBridgedIn(record) && !record.funding

export const depositFunder = (
  record: Pick<
    SipaDeposit,
    "intent" | "direct" | "funding" | "fundingFromAddress" | "walletAddress"
  >,
  readsFills: boolean,
): string | undefined =>
  fundingUnread(record, readsFills) || record.funding === "bridge"
    ? undefined
    : record.fundingFromAddress ?? record.walletAddress
