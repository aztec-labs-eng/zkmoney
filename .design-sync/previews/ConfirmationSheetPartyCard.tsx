import { ConfirmationSheetPartyCard, GradientInitialAvatar } from "@obsidion/web-ds"

export const Plain = () => (
  <div style={{ width: 360 }}>
    <ConfirmationSheetPartyCard
      name="@cyphergirl"
      handle="zk.money"
      trailingText="$25.00"
      avatar={<GradientInitialAvatar name="cyphergirl" size={40} />}
    />
  </div>
)

export const LinkedBadge = () => (
  <div style={{ width: 360 }}>
    <ConfirmationSheetPartyCard
      name="@archie"
      nameBadge="Linked"
      handle="archie.zk.money"
      trailingText="$12.00"
      avatar={<GradientInitialAvatar name="archie" size={40} />}
    />
  </div>
)

export const IncomingGreen = () => (
  <div style={{ width: 360 }}>
    <ConfirmationSheetPartyCard
      name="@honktheg00se"
      handle="zk.money"
      trailingText="+$50.00"
      trailingColor="#56E79D"
      trailingSubtitle="zkUSD"
      avatar={<GradientInitialAvatar name="honktheg00se" size={40} />}
    />
  </div>
)
