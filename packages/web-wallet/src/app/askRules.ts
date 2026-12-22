import { frontAskRules } from "@obsidion/front-core"

export const registrationAsks = frontAskRules({
  earned_tag: {
    name: "VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL",
    read: () => import.meta.env.VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL,
  },
  standard: {
    name: "VITE_REGISTRATION_ASK_DEPOSIT_TOTAL",
    read: () => import.meta.env.VITE_REGISTRATION_ASK_DEPOSIT_TOTAL,
  },
})

export const { askedTotal, askRules, admissionRules } = registrationAsks
