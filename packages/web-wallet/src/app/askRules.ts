/** This build's registration asks: Vite's build-time figures, else core's constants. */
import { frontAskRules } from "@obsidion/front-core"

// Read as literals: Vite substitutes `import.meta.env.X` at build time, and a computed key is not
// substituted at all.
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
