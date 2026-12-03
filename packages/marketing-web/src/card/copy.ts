import { CARD_REGIONS } from "./regions"

export const cardCopy = {
  meta: {
    title: "zk.money Card — Early access",
    description:
      "Spend anywhere major cards are accepted without broadcasting your balance or purchases on-chain. Request early access to the zk.money Card.",
    imageAlt: "zk.money Card early access",
  },
  nav: {
    homeLabel: "zk.money home",
    badge: "Card",
    status: "Early access",
  },
  hero: {
    title: "Tap to pay ",
    titleEnd: "with zk.money.",
    lede: "Spend straight from your balance wherever major cards are accepted, while your on-chain history stays private.",
  },
  form: {
    emailLabel: "Email",
    emailPlaceholder: "you@example.com",
    regionLabel: "Region",
    regionPlaceholder: "Select your region",
    regions: {
      eap: CARD_REGIONS[0],
      eca: CARD_REGIONS[1],
      lac: CARD_REGIONS[2],
      menap: CARD_REGIONS[3],
      na: CARD_REGIONS[4],
      sa: CARD_REGIONS[5],
      ssa: CARD_REGIONS[6],
    },
    submit: "Request early access",
    submitting: "Saving…",
    finePrintBefore: "By requesting early access, you agree to the ",
    termsLink: "Terms",
    finePrintMiddle: " and ",
    privacyLink: "Privacy Policy",
    finePrintAfter: ".",
    errors: {
      emailRequired: "Enter your email address.",
      emailInvalid: "Enter a valid email address.",
      regionRequired: "Select your region.",
    },
    done: {
      title: "You’re on the list.",
      bodyBefore: "We’ll write when invites open in ",
      bodyAfter: ", and may reach out sooner for optional feedback.",
      shareBtn: "Share link",
      shareCopied: "Link copied",
      reset: "Use a different email",
    },
  },
  showcase: {
    cardLabel: "zk.money Card concept preview",
    brand: "zk.money",
    lastFour: "••••",
    switchLabel: "Whose view of your spending",
    mine: "You see",
    public: "The public sees",
    balanceLabel: "Card balance",
    balanceValue: "$2,480.00",
    rows: {
      espresso: {
        glyph: "E",
        merchant: "Morning espresso",
        detail: "Paris",
        amount: "−$4.80",
      },
      hotel: {
        glyph: "K",
        merchant: "Hotel in Kyoto",
        detail: "3 nights",
        amount: "−$640.00",
      },
      dinner: {
        glyph: "D",
        merchant: "Late dinner",
        detail: "San Francisco",
        amount: "−$86.00",
      },
    },
  },
  perks: {
    eyebrow: "Why join early",
    access: {
      title: "First in line",
      body: "Invites roll out region by region. Joining puts you in the opening wave when yours goes live.",
    },
    terms: {
      title: "First look at perks",
      body: "If we run launch promotions, like boosted cashback or lower fees, early sign-ups will be the first considered. Nothing is promised yet.",
    },
    shape: {
      title: "Shape the card",
      body: "Before launch, we’ll invite volunteers from the list for short conversations and feedback on limits, rewards, and everyday details.",
    },
  },
  footer: {
    tagline: "Built on the Aztec Network.",
    backHome: "zk.money",
    wallet: "Web wallet",
    docs: "Docs",
    cardTerms: "Terms",
    cardPrivacy: "Privacy",
  },
} as const
