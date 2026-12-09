export default {
  waiting: "Publishing your address shortly",
  proving: "Publishing your address…",
  stage: {
    preparing: "Preparing transaction…",
    proving: "Proving privately…",
    mining: "Publishing your address…",
  },
  unlock: "Unlock your wallet to publish this address",
  registration: "Publishes once your tag is registered",
  moving: "Publishes once your balance has moved",
  // Proposed copy, pending review: a relay deployment publishes an unfunded address once funds arrive.
  funds: "Publishes once funds arrive",
  retrying: "Couldn't publish yet. Trying again soon",
  retry: "Re-broadcast",
} as const
