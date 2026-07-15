import { AmountSourceCard } from "@obsidion/web-ds"

const amount = (text: string) => (
  <span style={{ fontFamily: "var(--font-display)", fontSize: 32, fontWeight: 600 }}>{text}</span>
)

export const Default = () => (
  <AmountSourceCard senderName="You" senderHandle="@cyphergirl" balance={245.5} amount={amount("$50")} />
)

export const WholeBalance = () => (
  <AmountSourceCard senderName="Goose" senderHandle="@honktheg00se" balance={500} amount={amount("$120")} />
)
