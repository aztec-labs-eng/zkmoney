import { useEffect, useState } from "react"
import { Button, Stack, Text, TextInput } from "@mantine/core"
import { AztecAddress, createPXEClient } from "@aztec/aztec.js"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
// import { useAccount } from "./react"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"

// from wallet-sdk
import { AztecWalletConnector } from "./sdk/popup"
import { Dapp } from "./sdk/types"
import { BrowserPopupWallet } from "./sdk/popupWallet"

const OBSIDON_WALLET_POPUP_URL = "http://localhost:5173/sign"
const PXE_URL = "http://localhost:8080"
const pxe = createPXEClient(PXE_URL)

const wallet = {
  name: "obsidion_wallet_local",
  url: OBSIDON_WALLET_POPUP_URL,
}

const app: Dapp = {
  name: "Example App",
  url: "http://localhost:3000",
}

const sdk = new AztecWalletConnector(wallet)

const permissions = {
  chains: [1],
  methods: [
    "aztec_connect",
    "aztec_sendTransaction",
    "aztec_execute",
    "aztec_simulate",
    "aztec_addNote",
    "aztec_addContact",
  ],
  events: [],
}

export function Example() {
  // const account = useAccount(sdk)
  const [account, setAccount] = useState<BrowserPopupWallet | undefined>(undefined)

  const [tokenContract, setTokenContract] = useState<TokenContract | null>(null)
  const [tokenAddress, setTokenAddress] = useState<string | null>(null)
  const [amount, setAmount] = useState<string | null>(null)
  const [loading, setLoading] = useState<boolean>(false)

  useEffect(() => {
    if (tokenAddress && account) {
      const initTokenContract = async () => {
        const tokenContract = await TokenContract.at(AztecAddress.fromString(tokenAddress), account)
        setTokenContract(tokenContract)
      }
      initTokenContract()
    }
  }, [tokenAddress, account])

  const handleConnect = async () => {
    setLoading(true)
    console.log("window.location.host: ", window.location.host)

    console.log("Clicked!")
    console.log("sdk: ", sdk)

    const account = await sdk.connect(permissions, app)

    console.log("account: ", account)

    if (!account) return
    // setAccount(account);
    setAccount(account[0])
    setLoading(false)
  }

  const handleDisconnect = async () => {
    await sdk.disconnect()
    setAccount(undefined)
    setTokenContract(null)
    setTokenAddress(null)
  }

  const handleSendTx = async (isPrivate: boolean) => {
    if (!account) return
    setLoading(true)
    const accs = await getDeployedTestAccountsWallets(pxe)

    if (!tokenContract) return

    if (!amount) return

    console.log("sending token")

    const txHash = await tokenContract
      .withWallet(account)
      .methods[isPrivate ? "transfer_in_private" : "transfer_in_public"](
        account.getAddress(),
        accs[1].getAddress(),
        BigInt(amount) * BigInt(1e18),
        0,
      )
      .send()
      .wait()

    // console.log("txHash: ", txHash.txHash.toString());
    console.log("txHash: ", txHash)
    setLoading(false)
  }

  return (
    <Stack align="center" justify="space-between" gap="md" mt={100}>
      <Text mb={30} size="30px">
        Example App for Token Transfer
      </Text>

      {account ? (
        <>
          <Text size="sm">Account: {account.getAddress().toString()}</Text>

          {tokenContract && tokenAddress ? (
            <>
              <Text size="sm">Token: {tokenAddress}</Text>
              <TextInput
                style={{ width: "50%" }}
                placeholder="Amount"
                value={amount || ""}
                onChange={(e) => setAmount(e.target.value)}
              />
              <div style={{ display: "flex", gap: 10 }}>
                <Button mt={10} onClick={() => handleSendTx(true)}>
                  Send Token (Private)
                </Button>
                <Button mt={10} onClick={() => handleSendTx(false)}>
                  Send Token (Public)
                </Button>
              </div>
            </>
          ) : (
            // make the input wider
            <TextInput
              style={{ width: "50%" }}
              placeholder="Token Address"
              value={tokenAddress || ""}
              onChange={(e) => setTokenAddress(e.target.value)}
            />
          )}
          <Button onClick={handleDisconnect}>Disconnect</Button>
        </>
      ) : (
        <>
          <Button onClick={handleConnect}>Connect</Button>
        </>
      )}
      {loading && <Text>Loading...</Text>}
    </Stack>
  )
}
