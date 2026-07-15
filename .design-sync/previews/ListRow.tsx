import { ComingSoonPill, IconCircle, ListRow, RowChevron } from "@obsidion/web-ds"

export const TagMethod = () => (
  <ListRow
    title="zk.money tag"
    subtitle="Send instantly to any @tag"
    leading={<IconCircle name="at" />}
    trailing={<RowChevron />}
  />
)

export const EmailMethod = () => (
  <ListRow
    title="Email"
    subtitle="Send to anyone with an email address"
    leading={<IconCircle name="mail" />}
    trailing={<RowChevron />}
  />
)

export const CardComingSoon = () => (
  <ListRow
    title="Card payment"
    subtitle="Top up with a debit card"
    disabled
    floatingTrailing
    leading={<IconCircle name="wallet" />}
    trailing={<ComingSoonPill />}
  />
)
