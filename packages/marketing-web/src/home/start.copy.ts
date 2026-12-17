export const start = {
  title: "Claim your tag",
  lede: "One name for people to pay you. No wallet address needed.",
  tagLabel: "Your tag",
  tagPrefix: "@",
  tagSuffix: ".zk.money",
  tagPlaceholder: "yourname",
  cta: "Continue",
  status: {
    idle: "Use 1 to 31 letters, numbers, underscores or hyphens.",
    checking: "Checking availability…",
    available: "That tag is available.",
    taken: "That tag is taken. Try another.",
    invalid: "Use 1 to 31 letters, numbers, underscores or hyphens. No hyphen at either end.",
    unavailable: "Check availability in the wallet",
  },
  past: {
    prompt: "Used zk.money before?",
    link: "Your tag is free.",
  },
  preview: {
    sample: "yourname",
  },
} as const