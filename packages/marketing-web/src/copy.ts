import { faq } from "./home/faq.copy"
import { how } from "./home/how.copy"
import { invest } from "./home/invest.copy"
import { overview } from "./home/overview.copy"
import { oxide } from "./home/oxide.copy"
import { passkeys } from "./home/passkeys.copy"
import { privacy } from "./home/privacy.copy"
import { receive } from "./home/receive.copy"
import { savings } from "./home/savings.copy"
import { send } from "./home/send.copy"
import { start } from "./home/start.copy"
import { tags } from "./home/tags.copy"
import pastUsers from "./pastUsers/pastUsers.copy"
import waitlist from "./waitlist/waitlist.copy"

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
  nav: {
    menu: "Menu",
    label: "Site",
    features: "Features",
    privacy: "Privacy",
    how: "How it works",
    faq: "FAQ",
  },
  hero: {
    title: "A private wallet for",
    titleEnd: "onchain money",
    lede: "Own your money, but privately. Send, receive, save and invest smarter.",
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
  how,
  faq,
  closing: {
    title: "A private wallet, in your pocket",
  },
  footer: {
    tagline: "Built on the Aztec Network.",
  },
  film: {
    label: "The zk.money film",
    close: "Close",
  },
  pastUsers,
  waitlist,
} as const
