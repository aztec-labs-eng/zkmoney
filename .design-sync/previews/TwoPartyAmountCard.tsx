import { TwoPartyAmountCard } from "@obsidion/web-ds"

const amount = (text: string) => (
  <span style={{ fontFamily: "var(--font-display)", fontSize: 16, fontWeight: 600 }}>{text}</span>
)

export const SendReceivePair = () => (
  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
    <TwoPartyAmountCard
      role="youSend"
      cornerStyle="top"
      person={{ name: "You", handle: "@cyphergirl", ringed: true }}
      amount={amount("$120")}
    />
    <TwoPartyAmountCard
      role="receive"
      cornerStyle="bottom"
      person={{ name: "Goose", handle: "@honktheg00se" }}
      amount={amount("$120")}
    />
  </div>
)

export const SingleWithBalance = () => (
  <TwoPartyAmountCard
    role="youSend"
    cornerStyle="all"
    balance={245.5}
    person={{ name: "You", handle: "@cyphergirl", ringed: true }}
    amount={amount("$50")}
  />
)
