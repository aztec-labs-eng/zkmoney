# Share a paylink.

A 70-second product video on two phones: a sender builds a $100 paylink in the real wallet, drops it into a chat, and the recipient — someone with no zk.money account — opens the link, picks a tag as the paylink funds her new account (no deposit needed), and accepts the payment, with the Ethereum route shown as the alternative. The sender's phone is pure wallet footage; the chat lives on the recipient's phone as original animated UI.

Watch `preview-1080p.mp4`; `share-a-paylink.mp4` is the 3840×2160, 60 fps master (H.264 High, AAC 48 kHz stereo). `poster.png` is the cover.

## Story

| Time | Beat |
| --- | --- |
| 0–3 | Title: "Send money with a paylink." |
| 3–11 | The thread. "can you send me the $100 for dinner and groceries?" → "don't even need your account number". |
| 11–29 | Sender's phone: Send → Send via paylink → $100 and the note → expiry → review ("Recipient: No account needed") → Create paylink → passkey sheet (held) → create (sped up) → Copy paylink → Copied! |
| 29–34 | The paylink card lands in the chat — "Share the payment link." "wait do i need zk.money for this?" → "nope. the link sets you up, no deposit needed". |
| 35–37 | The link opens on the visitor page — "Someone sent you $100" — "Two ways to claim." |
| 37–43 | Tap "Receive to zk.money" → the ticket-funded signup: choose @maya → "Welcome maya!" with the split the link pays (Paylink 100 DAI, "Tag price: Waived", network fee) under "No deposit needed. / The paylink opens your account." |
| 43–48 | The claim prompt the signup lands on: "Accept into zk.money. Private. No fee." → Accept → claiming at real time. |
| 48–52 | The feed settles — "Received via paylink +$100.00", balance $100.00 — then "+$100. Received. Privately. No address shared." |
| 52–57 | The alternative: "Withdraw to Ethereum." → back to the prompt → "Claim to an Ethereum wallet instead" → paste an address → Review your claim. |
| 57–58 | The chat returns: "got it!!" → "told you". |
| 59–64 | "On zk.money, the sender never sees": their address, wallet and history reveal one by one as dots. |
| 64–70 | Outro: "Send anyone a paylink." · Every paylink is an invite. · launch.zk.money |

## Voice-over

| Time | Line |
| --- | --- |
| 0:00 | "Send money with nothing but a link." |
| 0:03 | "A friend needs the hundred from the weekend. No account number. No bank details. Just a link." |
| 0:11 | "In zk.money: Send, then Send via paylink. Amount, a note." |
| 0:20 | "Pick an expiry, review, confirm with your passkey. Copy the link." |
| 0:29 | "Drop it anywhere a link works. Any chat. Any app." |
| 0:34 | "They open it: a hundred dollars, two ways to claim." |
| 0:38 | "New to zk.money? No deposit needed. The link opens your account." |
| 0:43 | "Accept. Private, and no fee." |
| 0:46 | "A hundred dollars, received." |
| 0:50 | "Or send it to an Ethereum wallet. Just paste an address." |
| 0:55 | (silence — let "got it!!" and "told you" land) |
| 0:57 | "The sender never sees their address, wallet, or history." |
| 1:00 | "Send anyone a paylink. Every link is an invite." (End card: launch.zk.money) |

## Sources and capture honesty

All three takes are fresh tier 1 captures from `capture.mjs` on the ui-capture demo server: `?demo=funded` fixtures, `flowFixture=success` for the signing hand-off, `flowEntry=visitor` for the deterministic paylink fragment, and `balanceFixture` so the balances add up ($250 before the send; $100 after the claim, because the fixture claim credits the feed but never moves the balance). The recipient runs `?demo=empty` — a fresh wallet with a $0 balance and an empty feed, so the claim takes her from $0 to $100.00 with no prior transactions. `?handle=maya` renames the recipient's demo identity so the two phones read as two people. No real account, passkey, chain or service is touched; `shots-*/report.json` record the network guard verdict. The $100 amount and the note "Dinner and groceries for the weekend, including the train tickets home." are what the receiver-side fixture hard-codes for the visitor link, so the sender side types exactly that and the two phones agree.

The visitor take (`?demo=onboarding` on `/link`) is the link opened by someone with no account: the real "Choose how to receive payment" page and the real signup wizard — choose a tag, then the "Create account" step where the quote shows the paylink covering the whole registration: "Tag price: Waived", no deposit held, just the sweep's network costs. The offer read (`GET /domain/info` on the account service) is answered by a capture route stub — the service doesn't exist in the demo env — and the take stops at "Create account with passkey": the WebAuthn ceremony and the registration sweep are real and can't run on fixtures, so the film cuts to the claim prompt the finished signup surfaces. The stubbed offer advertises a 50 DAI threshold and a zero-fee, zero-minimum ticket schedule — the "You'll receive 99.27 DAI / Network fee 0.73" split is what the app prices from it, representative rather than a promise about live numbers.

The chat, the paylink card in it, and the copy are illustration. Every wallet tap the film shows is a real click the capture performed; tap rings and click sounds sit on the recorded click positions and times. The sender's create-after-sign beat carries a "SPED UP" badge; the claim itself plays at real time. A persistent footer identifies the footage as a product demo with fictional funds and simulated outcomes.

The privacy beat follows https://docs.zk.money/docs/privacy and is scoped to the zk.money claim: payments between zk.money users are private; the Ethereum route pastes an address and deposits to and withdrawals from Ethereum are public — the fine print says so.

## Rebuild

From the repository root, with built web deps, Playwright Chromium and ffmpeg:

```sh
node tutorials/share-a-paylink/capture.mjs          # all three captures → .frames-{sender,recipient,visitor}/, shots-*/
for v in sender recipient visitor; do mkdir -p tutorials/share-a-paylink/.frames-$v/small; for f in tutorials/share-a-paylink/.frames-$v/f*.jpg; do ffmpeg -loglevel error -y -i "$f" -vf scale=369:800 -q:v 3 tutorials/share-a-paylink/.frames-$v/small/$(basename "$f"); done; done
node tutorials/share-a-paylink/film.mjs --stills 6,22,36   # layout review into review/
node tutorials/share-a-paylink/film.mjs --fast      # 1080p30 review render (preview-fast.mp4)
node tutorials/share-a-paylink/film.mjs             # 4K60 master, preview-1080p.mp4, poster.png, review/ frames, shots/build.json
```

`spec.js` owns the story: chat lines and times, copy cards, the two clip lists that map capture beats onto film time, the chain and outro cards. `page.js` lays every frame out from `t` alone. `film.mjs` resolves beats, maps real click times into the film for the soundtrack, drives Chromium through ffmpeg, and mixes audio with the kit (`_kit/lib/audio.mjs`: music bed, message pops, click blips, keystroke ticks) mastered to −16 LUFS.
