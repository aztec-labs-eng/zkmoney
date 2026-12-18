import { cardPromo } from "./cardPromo"
import { faq } from "./home/faq/faq.copy"
import { invest } from "./home/invest/invest.copy"
import { overview } from "./home/overview/overview.copy"
import { oxide } from "./home/oxide/oxide.copy"
import { passkeys } from "./home/passkeys/passkeys.copy"
import { privacy } from "./home/privacy/privacy.copy"
import { receive } from "./home/receive/receive.copy"
import { savings } from "./home/savings/savings.copy"
import { send } from "./home/send/send.copy"
import { start } from "./home/start/start.copy"
import { tags } from "./home/tags/tags.copy"
import notFound from "./notFound/notFound.copy"
import pastUsers from "./pastUsers/pastUsers.copy"
import waitlist from "./waitlist/waitlist.copy"

const heroRotator = [
  "Your balance is nobody's business.",
  "Send money without showing your activity.",
  "Request money without exposing your wallet.",
  "Send money without asking for an address.",
  "Split the bill without chasing anyone.",
  "Earn on savings, take it out any time.",
]

export const copy = {
  meta: {
    title: "zk.money: a private wallet for onchain money",
    description:
      "zk.money is a private, self-custodial wallet on the Aztec Network. Send and receive with a tag or a link, earn on savings and buy ether. Private by default.",
    imageAlt: "zk.money, your money is your business",
  },
  skip: "Skip to content",
  home: "zk.money home",
  signIn: "Sign in",
  createAccount: "Create account",
  github: "Source on GitHub",
  newTab: " (opens in a new tab)",
  trustModel: "Trust model",
  strip: {
    tag: "Early access",
    copy: cardPromo
      ? "The mobile app, zk.money Card and beta program are on the way."
      : "The mobile app and beta program are on the way.",
    copyShort: cardPromo
      ? "The app, Card and beta are on the way."
      : "The app and beta are on the way.",
    join: "Join the list",
  },
  nav: {
    menu: "Menu",
    close: "Close menu",
    label: "Site",
    features: "Features",
    privacy: "Privacy",
    security: "Security",
    faq: "FAQ",
    early: cardPromo ? "The app and Card are on the way" : "The app and beta are on the way",
  },
  hero: {
    title: "A private wallet for onchain money",
    card: "Card early access",
    rotatorLabel: "What you can do",
    rotator: heroRotator,
    rotatorJson: JSON.stringify(heroRotator),
    promisesLabel: "At a glance",
    promises: {
      seed: "No seed phrase",
      custody: "Self-custodial",
      source: "Open source",
    },
  },
  overview,
  privacy,
  tags,
  send,
  receive,
  savings,
  invest,
  passkeys,
  oxide,
  start,
  faq,
  closing: {
    title: "A private wallet,",
    titleEnd: "in your pocket",
    lede: "The zk.money app for iPhone and Android is coming soon.",
    join: "Join the list",
  },
  footer: {
    tagline: "Built on the Aztec Network.",
    label: "Footer",
    product: "Product",
    wallet: "Web wallet",
    desktop: "Desktop app",
    mobile: "Mobile app",
    soon: "Coming soon",
    learn: "Learn",
    getStarted: "Get started",
    docs: "Docs",
    privacy: "Privacy model",
    legal: "Legal",
    privacyPolicy: "Privacy policy",
    terms: "Terms",
    githubIcon: "zk.money on GitHub",
    x: "zk.money on X",
  },
  notFound,
  pastUsers,
  waitlist,
} as const
