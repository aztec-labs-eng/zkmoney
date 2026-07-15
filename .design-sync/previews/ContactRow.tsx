import { ContactRow } from "@obsidion/web-ds"

export const L2Handle = () => <ContactRow tag="cyphergirl" onClick={() => {}} />

export const L1LabeledWallet = () => (
  <ContactRow tag="0x8f31…c2ab" name="Trading Wallet" isL1 onClick={() => {}} />
)

export const L1UnlabeledAddress = () => (
  <ContactRow tag="0x1a2…9fe3" name="External Wallet" isL1 onClick={() => {}} />
)
