export default {
  title: "Approve to finish",
  lead: "Almost there. One last approval with {approver} and you're done.",
  // Proposed: A6 draws a single prompt.
  leadMore: "Almost there. A few more approvals with {approver} and you're done.",
  one: "One more passkey prompt",
  count: "{count} more passkey prompts",
  several: "A few more passkey prompts",
  approve: "Approve with {approver}",
  closed: {
    lead: "The window closed before you approved. Your backup won't work until you do.",
    detail: "Prompt closed, try again",
  },
  // Proposed: no frame covers a move that stopped part way.
  paused: {
    lead: "Part of your balance couldn't move. Try again to finish adding your backup.",
    detail: "Paused, try again",
  },
  tryAgain: "Try again",
  // Proposed: no frame covers step 4 while the wallet works on its own.
  working: {
    title: "Finishing your backup",
    lead: "Almost there. Go ahead and close the tab. We'll keep working on it.",
    detail: "Getting the last step ready",
    linkExpiring: "A payment link is about to expire. It's reclaimed once it does.",
  },
  close: "Close",
} as const
