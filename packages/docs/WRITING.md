---
title: zk.money docs writing guidelines
---

# zk.money docs writing guidelines

These rules apply to every page in `content/`, whether a person or an AI agent writes it. They are the only style rules for the docs: the style rules in the repository's `CLAUDE.md` cover everything else and do not apply here. The legal pages (`terms.md`, `privacy-policy.md`) carry counsel's text and are exempt. Operator reference pages (How to run a relayer, How to run an enclave, zkmoney CLI) may use H3s and go over the length caps, because readers look things up in them.

## Reader

- The reader is a zk.money user. Assume they may be new to non-custodial technology.
- Each page answers at least one of these questions: what is this, how do I do X, or what happens if Y.
- Lead with the answer. Put detail and edge cases later in the page, or on a linked deeper page.
- Start broad and simple, then link to deeper pages. Never make users read detail to find the basics.
- Describe a feature by what users can do with it, not by the contracts behind it.

## Voice

- Plain, calm and confident. Neutral. A little personality is fine, but never edgy.
- When a feature matters, say why in one sentence, then move on. Describe the value. Do not use marketing language.
- Call the product and team "zk.money". Never use "we".
- Talk to the reader as "you". Use "users" only for something true of everyone together ("All users share 60 ETH of deposit capacity", "No zk.money service holds a user's keys").
- In step-by-step instructions, use the imperative ("Select **Deposit**"). Do not use "you" or "users" in steps.
- US spelling (organization, color, recognize).
- Use "money" or "funds", whichever reads better in the sentence. "Send money" suits a person paying a friend, and "your funds stay yours" suits a statement about custody. Do not change one to the other only for consistency.
- Keep the line wrapping of the file you edit.
- Short sentences, one idea each. Keep most sentences under 25 words.
- Use active voice and present tense.
- No serial comma unless it is needed for clarity.

## Terminology

Use the same term every time. Never switch between synonyms.

| Use | Never |
| --- | --- |
| zk.money (always lowercase, even at the start of a sentence) | Zk.money, ZK.money, zkMoney |
| the Aztec Network | Aztec, the network, Aztec chain |
| Aztec Labs (the developer of the open source code) | Aztec, the Aztec team, we |
| AZTEC token | Aztec token, aztec |
| non-custodial | self-custodial, custodial-free, trustless |
| passkey | Passkey, pass key |
| deposit address | receive address, wallet address |
| private balance | shielded balance, hidden balance |
| web wallet, desktop app | web app, local app, client |
| Oxide, Oxide enclave | enclave (on its own), TEE |
| users (for everyone together) | customers, folks, people like you |

"Aztec" on its own is allowed only inside a defined term (the Aztec Network, Aztec Labs, AZTEC token).

## Overview page

The overview answers these questions, in this order:

1. What zk.money is, in one sentence.
2. What makes it different: private and non-custodial, one line each.
3. What to know before starting: passkeys, limits, single-use deposit addresses.
4. Where to go next, by task: deposit, send, withdraw, run it yourself.

No mechanism detail on the overview. Link to it.

## Boundary with the Oxide docs

- zk.money docs explain how to use zk.money and what it means for users.
- Explain Oxide in one sentence at most, then link to the Oxide docs.
- Never restate Oxide's mechanism or trust assumptions in zk.money docs.

## Privacy and security claims

- Use "private". Never use: anonymous, anonymity, untraceable, unhackable, invisible, mixer, mixing, 100% secure, bulletproof.
- Be precise about what is private and what is public. Say what is visible and to whom.
- State non-custody plainly: no zk.money service holds a user's keys or can move a user's funds.
- Use absolutes (no one, never, cannot) only when code enforces them.
- Privacy is a normal expectation, the same as not publishing a bank statement. Never imply zk.money helps anyone evade laws, sanctions or taxes.
- Never claim a guarantee stronger than the code provides. Every trust or privacy claim needs engineer sign-off before it merges.

## Jargon

- Avoid jargon on entry pages (Overview, Get started, FAQ).
- When a technical term is necessary, use the same full term every time (Oxide enclave, not enclave). Link its first use on each page to the glossary.
- Define each term once, in the glossary. Do not redefine it in body text.

## Structure

- H1 is the page title only. Use H2 for sections. No H3 or deeper.
- Maximum H2s: 4 on entry pages, 6 on any other page.
- Write headings in sentence case and make them describe the content ("Deposit from another network"). No clever headings.
- Open with one or two sentences saying what the page covers. No preamble.
- Length caps: entry pages 300 words, task pages 600 words, concept pages 900 words. Over the cap, cut or split.
- Use numbered lists for steps, one action per step. Use bullets for unordered items. Use paragraphs for explanation.
- Bold is only for UI labels users click. Never use it for emphasis.
- Put a warning in one plain sentence directly before the step it applies to.
- Link to an existing page instead of repeating its content.
- Do not end with a summary or recap.

## Banned (LLM-isms)

Words: seamless, seamlessly, robust, leverage, delve, empower, unlock, elevate, streamline, effortless, cutting-edge, game-changer, revolutionary, crucial, vital, essential, landscape, realm, journey, harness, peace of mind, ensure, it's worth noting, powered by, layer of security, walks you through, for more details.

Constructions:

- Things given needs or agency they don't have ("a tag needs $1", "each move pays an L1 fee"). Say what the person does or pays.
- Pronouns with no clear subject ("Part of it pays…"). Name the thing instead.
- "It's not X, it's Y" or "not just X, but Y"
- "Whether you're X or Y"
- Lists of three for rhythm ("fast, secure and private")
- Rhetorical questions
- Openers like "In today's world", "Let's", "Welcome to", "Ready to"
- Closers like "In summary", "That's it!", "Happy sending"
- Colon reveals ("Here's the thing:", "The result?")
- Stacked hedges ("may potentially", "could possibly")
- Em dashes
- Exclamation marks
- Emojis
- "Important:" or "Note:" labels in front of ordinary sentences

## Examples

Lead with the answer

- Don't: "zk.money is built on the Aztec Network. The Aztec Network is a fully private, fully programmable network on top of Ethereum. Therefore, your zk.money transactions do not show your balance, amounts, or participants..."
- Do: "Payments inside zk.money are private. Balances, amounts and participants are not public. Deposits from Ethereum are public, like every Ethereum transaction."

No marketing filler

- Don't: "Whether you're new to crypto or a seasoned user, zk.money offers a seamless, secure, and private way to manage your funds."
- Do: "zk.money is an open source, non-custodial wallet for sending and receiving crypto privately."

No contrast trope

- Don't: "zk.money isn't just a wallet. It's a new way to think about privacy."
- Do: "zk.money keeps payment amounts and participants private."

Say who does what

- Don't: "A random tag needs $1, and a tag you choose needs $5."
- Do: "The deposit is $1 if you keep a random tag, or $5 if you choose your own. Part of the deposit pays the registration fee, and the rest becomes your opening balance."

Precise claims

- Don't: "Your transactions are completely anonymous and untraceable."
- Do: "Payments inside zk.money do not reveal the amount, sender or recipient. Deposits from Ethereum are public."

Plain warnings

- Don't: "**Important:** It's crucial to note that losing your passkey could potentially result in loss of access to your funds! 🔑"
- Do: "If a user loses their passkey, they lose access to the wallet. zk.money holds no copy of the wallet and cannot recover funds for users."

Steps

- Don't: "To get started, you'll first want to navigate to the Deposit screen, where you can then choose the asset you'd like to deposit."
- Do: "1. Select **Deposit**. 2. Choose an asset."
