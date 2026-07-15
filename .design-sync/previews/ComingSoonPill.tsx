import { ComingSoonPill, ListRow } from "@obsidion/web-ds"

export const Default = () => <ComingSoonPill />

export const OnPaymentMethodRow = () => (
  <div style={{ width: 320 }}>
    <ListRow
      title="Apple Pay"
      subtitle="Top up instantly with Apple Pay"
      disabled
      floatingTrailing
      trailing={<ComingSoonPill />}
    />
  </div>
)

export const CustomLabel = () => <ComingSoonPill label="Soon" />
