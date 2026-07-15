import { LiquidGlassPill } from "@obsidion/web-ds"

export const Neutral = () => <LiquidGlassPill label="Received" icon="reply" iconLeading />

export const GoldRequest = () => (
  <LiquidGlassPill
    label="Owes you"
    icon="clock"
    foreground="#EED04E"
    tint="#EED04E"
    tintOpacity={0.18}
    fallbackFill="rgba(238,208,78,0.08)"
  />
)

export const RoleChip = () => (
  <LiquidGlassPill label="You send" icon="arrowshape-right" labelTracking={-0.11} shadowRadius={10.9} />
)

export const LabelOnly = () => <LiquidGlassPill label="zk.money" />
