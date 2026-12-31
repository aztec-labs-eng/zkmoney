export default {
  proving: "Your device is making this withdrawal private. The amount is still in your balance.",
  submitting:
    "Waiting for the Aztec network to confirm it. The amount is still in your balance until then.",
  releasing:
    "The amount has been deducted from your balance. This withdrawal is being released to {chain}, which can take up to 40 minutes. Once {chain} accepts it, a relayer sends the money to the recipient.",
  awaitingRelayer:
    "The amount has been deducted from your balance and Ethereum has accepted this withdrawal. Waiting for a relayer to pay the recipient.",
  sendItYourself: "It's taking longer than usual, so you can send it yourself.",
  awaitingOwnFinalization:
    "Your finalization has been sent. Waiting for it to confirm and for the money to reach the recipient.",
  awaitingBridge:
    "The swap ran and your money is on its way to the other chain. Waiting for it to arrive.",
  releasesOnItsOwn: "Ethereum releases the money on its own. Reopen this link to check on it.",
  releasesLeft:
    "Ethereum releases the money on its own, {about} left. Reopen this link to check on it.",
  releasesUsually:
    "Ethereum releases the money on its own, usually in {about}. Reopen this link to check on it.",
  releaseDelayed: "This is taking longer than usual.",
  releaseItYourself: "No relayer has released it, so you can release it yourself.",
  swapLeg: "The released money is swapped to {output} before they reach the recipient.",
} as const
