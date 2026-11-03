export default {
  unlockPasskey: "Unlock your wallet with your passkey and try again.",
  unlockWallet: "Unlock the wallet before recovery",
  lookingUp:
    "This wallet is still looking up this deposit's details. Recovery becomes available once it has them.",
  noLongerHolds: "This deposit address no longer holds any {symbol}.",
  noEth: "This deposit address holds no ETH. It may already have been recovered.",
  cannotRecoverEth: "This deposit address cannot recover ETH. Contact support to move it.",
  gasLimit: "This transaction exceeds the network's gas limit and cannot be submitted.",
  wrongChain: "Switch to the deposit's original chain before recovery",
  enterDestination: "Enter the Ethereum address that should receive the recovered funds.",
  keysMismatch: "Wallet keys do not match this deposit's recovery account",
  signInToLookUp: "Sign in to look up this deposit.",
  signInToRefund: "Sign in to refund this deposit.",
  nothingToRefund: "This deposit has nothing left to refund. It may already be refunded.",
  helper: {
    title: "Recover your zk.money deposit",
    amount: "Amount",
    strandedAmount: "All {symbol}, and any deposit tokens at the address",
    depositAmount: "{amount} {symbol}, and any other tokens at the address",
    depositAddress: "Deposit address",
    recoveredTo: "Recovered to",
    network: "Network",
  },
  stranded: {
    unreadableV5:
      "Couldn't read v5. Check the old network node under Endpoints in Settings, then try again.",
    uncheckedRegistrations:
      "Couldn't check this wallet's registration addresses. Check your connection and try again.",
    noDepositAnyVersion: "This wallet has no deposit at that address on v6 or v5.",
    noDeposit:
      "This wallet has no deposit at that address. Open the wallet that made the address and try there.",
    otherNetwork: "This deposit address is on another network. Switch networks and try again.",
    lookingUp:
      "This wallet is still looking up this deposit's details. Try again once it has them.",
    notErc20: "That address is not an ERC-20 token on this network.",
    unknownSymbol: "tokens",
    unknownBalance: "All",
  },
} as const
