import { Card, TitleGradientText } from "@obsidion/web-ds"

export const Basic = () => (
  <Card style={{ width: 300 }}>
    <div style={{ fontSize: 14, fontWeight: 500 }}>Payment sent</div>
    <div style={{ fontSize: 12, color: "#BFC2D7", marginTop: 4 }}>@honktheg00se &middot; Today, 09:41</div>
  </Card>
)

export const TitledPanel = () => (
  <Card radius={16} padding={16} style={{ width: 300 }}>
    <TitleGradientText size={16}>Recent activity</TitleGradientText>
    <div style={{ fontSize: 12, color: "#BFC2D7", marginTop: 8 }}>3 payments this week &middot; $87.80 total</div>
  </Card>
)
