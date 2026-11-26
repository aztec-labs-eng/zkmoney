export default {
  proving: "Your device is proving this withdrawal privately. The amount is still in your balance.",
  submitting:
    "Waiting for the Aztec transaction to be mined. The amount is still in your balance until then.",
  releasing:
    "The amount has been deducted from your balance. This withdrawal is being released to {chain}, which can take up to 40 minutes. Once {chain} accepts it, a relayer sends the funds to the recipient.",
  awaitingRelayer:
    "The amount has been deducted from your balance and Ethereum has accepted this withdrawal. Waiting for a relayer to send the transaction that pays the recipient.",
  sendItYourself: "It's taking longer than usual, so you can send that transaction yourself.",
  takeItAsDai: "It's taking longer than usual, so you can take it as DAI.",
  awaitingOwnFinalization:
    "Your finalization transaction has been sent. Waiting for it to confirm and for the funds to reach the recipient.",
  awaitingSwap:
    "The DAI has been released to the swap escrow. Waiting for a relayer to run the swap that pays the recipient.",
  runItYourself: "It's taking longer than usual, so you can run the swap yourself.",
  awaitingOwnSwap:
    "Your swap transaction has been sent. Waiting for it to confirm and for the recipient to be paid.",
  awaitingBridge:
    "The swap ran and the funds are with the bridge. Waiting for it to deliver them on the other chain.",
  releasesOnItsOwn: "Ethereum releases the funds on its own. Reopen this link to check on it.",
  releasesLeft:
    "Ethereum releases the funds on its own, {about} left. Reopen this link to check on it.",
  releasesUsually:
    "Ethereum releases the funds on its own, usually in {about}. Reopen this link to check on it.",
  releaseDelayed: "This is taking longer than usual.",
  releaseItYourself:
    "No relayer has released it, so you can send the Ethereum transaction that does it yourself.",
  swapItYourself: "No relayer has run the swap, so you can run it yourself.",
  swapLeg: "The released funds are swapped to {output} before they reach the recipient.",
} as const
