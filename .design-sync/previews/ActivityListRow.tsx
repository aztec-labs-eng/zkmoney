import { ActivityListRow } from "@obsidion/web-ds"

export const Received = () => (
  <ActivityListRow counterparty="@cyphergirl" timestamp="Today, 11:15" amount="+$25.23" />
)

export const SentPending = () => (
  <ActivityListRow counterparty="@honktheg00se" timestamp="Today, 09:41" amount="-$23.57" statusLabel="Pending" />
)

export const UnclaimedPaylink = () => (
  <ActivityListRow
    counterparty="Payment link"
    avatarIcon="link"
    timestamp="12 Jul, 18:02"
    amount="-$50.00"
    statusLabel="Unclaimed"
    actions={[
      { title: "Share", icon: "share", actionStyle: "gradient" },
      { title: "Cancel", actionStyle: "neutral" },
    ]}
  />
)

export const RequestYouOwe = () => (
  <ActivityListRow
    counterparty="@archie"
    counterpartyBadge="Requested"
    timestamp="Yesterday, 16:20"
    amount="$12.00"
    statusLabel="You owe"
    actions={[{ title: "Pay", actionStyle: "gradient" }, { title: "Decline", actionStyle: "neutral" }]}
  />
)

export const Failed = () => (
  <ActivityListRow counterparty="@dana" timestamp="8 Jul, 10:12" amount="-$4.20" statusLabel="Failed" />
)
