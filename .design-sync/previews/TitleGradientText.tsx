import { TitleGradientText } from "@obsidion/web-ds"

export const SectionTitle = () => <TitleGradientText>Payments</TitleGradientText>

export const CardTitle = () => <TitleGradientText size={16}>Recent activity</TitleGradientText>

export const ContactHandle = () => (
  <TitleGradientText size={16} weight={500} family="body">
    @cyphergirl
  </TitleGradientText>
)

export const HeroAmount = () => (
  <TitleGradientText size={34} weight={700}>
    $1,024.00
  </TitleGradientText>
)
