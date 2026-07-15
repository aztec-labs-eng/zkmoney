import { GradientText } from "@obsidion/web-ds"

export const BrandLabel = () => <GradientText gradient="brand">zk.money</GradientText>

export const BrandTitle = () => (
  <GradientText gradient="brand" size={28} weight={600}>
    zk.money
  </GradientText>
)

export const TitleGradient = () => <GradientText size={20}>Payments</GradientText>

export const TitleAmount = () => (
  <GradientText size={32} weight={700}>
    $1,024.00
  </GradientText>
)
