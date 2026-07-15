import { GlassCircleButton, Icon } from "@obsidion/web-ds"

export const Close = () => (
  <GlassCircleButton onClick={() => {}} ariaLabel="Close">
    <Icon name="x" size={14} color="#fff" />
  </GlassCircleButton>
)

export const Profile = () => (
  <GlassCircleButton onClick={() => {}} ariaLabel="Profile">
    <Icon name="person" size={16} color="#fff" />
  </GlassCircleButton>
)

export const Decorative = () => (
  <GlassCircleButton>
    <Icon name="bell" size={16} color="#fff" />
  </GlassCircleButton>
)

export const Large = () => (
  <GlassCircleButton onClick={() => {}} size={56} ariaLabel="Scan QR">
    <Icon name="scan" size={20} color="#fff" />
  </GlassCircleButton>
)
