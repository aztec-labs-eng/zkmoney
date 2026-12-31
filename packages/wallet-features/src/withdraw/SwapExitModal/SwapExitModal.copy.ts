export default {
  started: "Started",
  to: "To",
  releaseMove: "Release move now",
  runRelease: "Release it now",
  moveRelease:
    "No relayer has released this move. You can release it yourself: the funds go on to {to}, the tip this move set aside for whoever releases it comes to you, and you pay the gas. If a relayer releases it first, your transaction fails.",
  /** The desktop helper page picks its account after the calldata is built, so the fee jar takes the tip. */
  desktopMoveRelease:
    "No relayer has released this move. You can release it yourself: the funds go on to {to}, and you pay the gas. The tip this move set aside goes to zk.money. If a relayer releases it first, your transaction fails.",
  /** A move that set no tip aside for whoever releases it. Proposed copy, pending review. */
  untippedMoveRelease:
    "No relayer has released this move. You can release it yourself: the money goes on to {to}, and you pay the network fee. If a relayer releases it first, your transaction fails.",
  // {symbol} is DAI or the vault's share token.
  moveRecoverInstead: "Or send the {symbol} to an Ethereum address instead of moving it.",
  moveSent: "Move sent on",
  moveSentTo: "Sent on to {to}. It shows there once it is claimed.",
  /** The exit the wallet asks the user to approve, filling `{run}` in `stages.execute`. */
  run: {
    move: "move",
    release: "release",
  },
  stages: {
    execute: {
      signing: "Approve the {run} in your wallet",
      awaitingBrowser: "Approve the {run} in your browser",
    },
    recover: {
      signing: "Approve the recovery in your wallet",
      awaitingBrowser: "Approve the recovery in your browser",
    },
    confirming: "Waiting for Ethereum confirmation",
  },
  /** A withdrawal on the multi-step executor, whose release runs its swap or bridge. */
  releaseRun: {
    swap: "No relayer has released this withdrawal. You can release it yourself: the DAI is swapped into ETH and paid to the recipient, the tip this withdrawal set aside for whoever releases it comes back to your wallet, and you pay only the gas. If a relayer releases it first, your transaction fails.",
    payout:
      "No relayer has released this withdrawal. You can release it yourself: the recipient is paid in {output}, the tip this withdrawal set aside for whoever releases it comes back to your wallet, and you pay only the gas. If a relayer releases it first, your transaction fails.",
    bridge:
      "No relayer has released this withdrawal. You can release it yourself: the DAI is converted to {output} and bridged to {chain}, the tip this withdrawal set aside for whoever releases it comes back to your wallet, and you pay only the gas. If a relayer releases it first, your transaction fails.",
  },
  /** The desktop helper page picks its account after the calldata is built, so the release tips the recipient. */
  desktopReleaseRun: {
    swap: "No relayer has released this withdrawal. You can release it yourself: the DAI is swapped into ETH and paid to the recipient, and you pay the gas. The tip this withdrawal set aside for whoever releases it goes to the recipient too. If a relayer releases it first, your transaction fails.",
    payout:
      "No relayer has released this withdrawal. You can release it yourself: the recipient is paid in {output}, and you pay the gas. The tip this withdrawal set aside for whoever releases it goes to the recipient too. If a relayer releases it first, your transaction fails.",
    bridge:
      "No relayer has released this withdrawal. You can release it yourself: the DAI is converted to {output} and bridged to {chain}, and you pay the gas. The tip this withdrawal set aside for whoever releases it goes to the recipient's address on Ethereum. If a relayer releases it first, your transaction fails.",
  },
  /** A withdrawal that set no tip aside for whoever releases it. Proposed copy, pending review. */
  untippedReleaseRun: {
    swap: "No relayer has released this withdrawal. You can release it yourself: the DAI is swapped into ETH and paid to the recipient, and you pay the network fee. If a relayer releases it first, your transaction fails.",
    payout:
      "No relayer has released this withdrawal. You can release it yourself: the recipient is paid in {output}, and you pay the network fee. If a relayer releases it first, your transaction fails.",
    bridge:
      "No relayer has released this withdrawal. You can release it yourself: the DAI is converted to {output} and bridged to {chain}, and you pay the network fee. If a relayer releases it first, your transaction fails.",
  },
  releaseUnchecked:
    "The wallet couldn't check whether this release can complete. You can still send it, but if it can't, the transaction fails and you lose the gas.",
  releaseRecoverInstead:
    "Or send the DAI to an Ethereum address instead of releasing the withdrawal.",
  /** A withdrawal a relayer or another device released or recovered while its sheet was open. */
  releaseGone:
    "This withdrawal changed while this sheet was open, so there is nothing left to send. Close the sheet to see where it is now.",
  savings: "Savings",
  mainAccount: "Main Account",
  moveFunds: "the move's money",
  // What a move out recovers while its share symbol is unread.
  shares: "vault shares",
  failed: {
    move: "Move failed",
    release: "Release failed",
    recovery: "Recovery failed",
  },
  title: {
    moveRecovered: "Move recovered",
    moveStuck: "Move taking too long",
    withdrawalRecovered: "Withdrawal recovered",
    withdrawalStuck: "Withdrawal taking too long",
    withdrawalReleased: "Withdrawal released",
    withdrawalUpdated: "Withdrawal updated",
    recover: "Recover withdrawal",
  },
  close: "Close",
  amount: "Amount",
  waiting: "Waiting",
  recipient: "Recipient",
  escrow: "Escrow",
  recipientValue: "{output} to {recipient}",
  network: "Network",
  recoverLabel: "Recover {symbol} to",
  addressPlaceholder: "0x…",
  invalidAddress: "That isn't a valid Ethereum address",
  recoverWarning:
    "Anyone can submit it, but only this address receives the {symbol}, so check it carefully.",
  checkingAddress: "Checking address…",
  addressBlocked: "This address can't be used here. Use a different one.",
  addressUnverified:
    "Couldn't verify this address. Check your internet connection or try another address.",
  recoverTo: "Recover {symbol} to {address}",
  recover: "Recover {symbol}",
  preparing: "Preparing…",
  browserOpened:
    "A page opened in your regular browser at {url}. If nothing appeared, {link} and open it there yourself.",
  copied: "copied",
  copyLink: "copy link",
  swapped: "Swapped to {output} and sent to {recipient}.",
  bridged:
    "Converted to {output} and bridged to {recipient} on {chain}. It arrives once the bridge fills the deposit.",
  recovered: "{amount} sent to {address}.",
  chosenAddress: "the address you chose",
  l1Tx: "Ethereum Tx",
  done: "Done",
} as const
