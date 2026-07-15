import { PromoBanner } from "@obsidion/web-ds"

export const InviteFriends = () => (
  <div style={{ width: 340 }}>
    <PromoBanner
      title="Invite friends and earn up to $50."
      ctaLabel="Invite friends"
      onCta={() => {}}
      onDismiss={() => {}}
    />
  </div>
)

export const Notifications = () => (
  <div style={{ width: 340 }}>
    <PromoBanner
      icon="bell"
      title="Catch incoming payments the moment they land."
      ctaLabel="Enable notifications"
      onCta={() => {}}
    />
  </div>
)
