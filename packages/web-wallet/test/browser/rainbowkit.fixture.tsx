import { StrictMode, useState } from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { WagmiProvider, http } from "wagmi"
import { mainnet } from "wagmi/chains"
import { getDefaultConfig, RainbowKitProvider, useConnectModal } from "@rainbow-me/rainbowkit"
import { metaMaskWallet } from "@rainbow-me/rainbowkit/wallets"
import { useStore } from "@obsidion/front-core/react"
import "@rainbow-me/rainbowkit/styles.css"
import "../../../design-system/src/styles/styles.css"
import "../../src/ui/shell/shell.css"
import { Modal } from "../../src/ui/parts/Modal"
import { RainbowKitModalLayer } from "../../src/ui/shell/RainbowKitModalLayer/RainbowKitModalLayer"
import { openL1Wallet } from "../../src/session/l1Wallet"
import { createDialogLayers, DialogLayersContext } from "../../src/ui/parts/dialogLayers"

const config = getDefaultConfig({
  appName: "Modal regression",
  projectId: "modal-regression",
  wallets: [{ groupName: "Wallets", wallets: [metaMaskWallet] }],
  chains: [mainnet],
  transports: { [mainnet.id]: http("http://127.0.0.1:1") },
})
const l1Wallet = openL1Wallet({ wagmi: config, report: (error) => console.error(error) })
function Fixture() {
  const [outer, setOuter] = useState(false)
  const [inner, setInner] = useState(false)
  const [another, setAnother] = useState("none")
  const { openConnectModal } = useConnectModal()
  const { pickerOpen } = useStore(l1Wallet.view)
  const connectAnother = () => {
    setAnother("waiting")
    void l1Wallet.connectAnother().then((wallet) => setAnother(wallet ? "connected" : "ended"))
  }
  return (
    <>
      <button onClick={() => setOuter(true)}>Open sheet</button>
      <button onClick={connectAnother}>Connect another wallet</button>
      <output aria-label="Picker">{pickerOpen ? "open" : "closed"}</output>
      <output aria-label="Another">{another}</output>
      {outer && (
        <Modal title="Outer" onClose={() => setOuter(false)}>
          <input aria-label="Amount" defaultValue="25" />
          <button onClick={openConnectModal}>Connect wallet</button>
          <button onClick={() => setInner(true)}>Open nested</button>
          {inner && (
            <Modal title="Inner" onClose={() => setInner(false)}>
              <button onClick={openConnectModal}>Connect nested wallet</button>
            </Modal>
          )}
        </Modal>
      )}
    </>
  )
}
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <DialogLayersContext.Provider value={createDialogLayers()}>
      <WagmiProvider config={config} reconnectOnMount={false}>
        <QueryClientProvider client={new QueryClient()}>
          <RainbowKitProvider>
            <RainbowKitModalLayer l1Wallet={l1Wallet}>
              <Fixture />
            </RainbowKitModalLayer>
          </RainbowKitProvider>
        </QueryClientProvider>
      </WagmiProvider>
    </DialogLayersContext.Provider>
  </StrictMode>,
)
