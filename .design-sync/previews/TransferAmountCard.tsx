import { TransferAmountCard } from "@obsidion/web-ds"

const amount = (text: string) => (
  <span style={{ fontFamily: "var(--font-display)", fontSize: 32, fontWeight: 600 }}>{text}</span>
)

export const FromToPair = () => (
  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
    <TransferAmountCard
      roleLabel="From:"
      cornerStyle="top"
      person={{ name: "You", handle: "@cyphergirl" }}
      balanceText="$245.50"
      amount={amount("$50")}
    />
    <TransferAmountCard
      roleLabel="To:"
      cornerStyle="bottom"
      person={{ name: "External Wallet", handle: "0x1a2…9fe3" }}
      balanceText="$0"
      amount={amount("$50")}
      amountCaption="≈ 0.0128 ETH"
    />
  </div>
)

export const BalanceLoading = () => (
  <TransferAmountCard
    roleLabel="From:"
    person={{ name: "You", handle: "@cyphergirl" }}
    balanceLoading
    amount={amount("$50")}
  />
)

export const WithCaption = () => (
  <TransferAmountCard
    roleLabel="To:"
    person={{ name: "External Wallet", handle: "0x1a2…9fe3" }}
    balanceText="$1,024"
    amount={amount("$50")}
    amountCaption="≈ 0.0128 ETH"
  />
)
