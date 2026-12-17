export const start = {
  title: "Claim your tag",
  ledeA: "One name for people to pay you. No ",
  ledeB: " needed.",
  tagLabel: "Your tag",
  tagPrefix: "@",
  tagSuffix: ".zk.money",
  tagPlaceholder: "yourname",
  cta: "Claim tag",
  error: {
    empty: "Enter your tag.",
    rules: "Use 1 to 31 letters, numbers, underscores or hyphens. No hyphen at either end.",
  },
  status: {
    idle: "",
    checking: "Checking availability…",
    available: "That tag is available.",
    taken: "That tag is taken. Try another.",
    invalid: "",
    unavailable: "Check availability in the wallet",
  },
  past: {
    prompt: "Used zk.money before?",
    link: "Your tag is free.",
  },
} as const