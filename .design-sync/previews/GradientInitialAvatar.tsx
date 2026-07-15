import { GradientInitialAvatar } from "@obsidion/web-ds"

export const Contact = () => <GradientInitialAvatar name="@cyphergirl" />

export const CurrentUserRinged = () => <GradientInitialAvatar name="@archie" size={64} ringed />

export const CustomColors = () => <GradientInitialAvatar name="@honktheg00se" colors={["#FF7A00", "#FE708B"]} />

export const Sizes = () => (
  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
    <GradientInitialAvatar name="@cyphergirl" size={32} />
    <GradientInitialAvatar name="@honktheg00se" size={44} />
    <GradientInitialAvatar name="@archie" size={64} />
    <GradientInitialAvatar name="@dana" size={96} />
  </div>
)
