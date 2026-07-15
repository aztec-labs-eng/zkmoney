import { PaymentMethodGrid } from "@obsidion/web-ds"

export const NewPayment = () => (
  <div style={{ width: 360 }}>
    <PaymentMethodGrid
      methods={[
        { label: "Send", icon: "send" },
        { label: "Receive", icon: "receive" },
        { label: "Link", icon: "link" },
        { label: "Scan", icon: "scan" },
        { label: "Bank", icon: "bank" },
        { label: "Email", icon: "mail" },
        { label: "Card", icon: "wallet", disabled: true },
        { label: "Deposit", icon: "tray-deposit" },
        { label: "Withdraw", icon: "tray-withdraw" },
      ]}
    />
  </div>
)
