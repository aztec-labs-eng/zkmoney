# Paper card design (read once, 2026-12-14)

File `01M9V48YB1S27FACZAE2PYMYXE`, "zk.money · Card (Dec 10 demo reference)". Read with `get_jsx` on the mobile Content frames (402 px wide) and sheet Overlays. Desktop artboards were not read: the mobile layout is a single column and desktop only widens it (not checked). Paper was never written to.

Paper is the Dec 10 demo reference. Its copy and behavior differ from the signerless design in places. Those places are listed at the end.

## Artboards

Page "Get a card" (Pa1), each as `N · Name` (mobile) and `Desktop · N · Name`:
1 Get a card (b160), 2 Available (b1AU), 3 Waitlist (b1FD), 4 Verify identity (b1JS), 5 Your details (b1PF), 6 Application pending (b1UO), 7 Not approved (b1Z7), 8 Set up your card (b22T).

Page "Card" (Pb2):
1 Card (b284), 2 Card locked (a2GX), 3 Withdrawal waiting (a2Q8), 4 Add funds (a2ZC, sheet over Card), 5 Transaction (a3AL, sheet), 6 Replace card (a3LT, sheet).

## Coverage of the required flows

| Flow | Artboard |
|---|---|
| Eligibility | 1 Get a card, 2 Available, 3 Waitlist |
| Apply: KYC | 4 Verify identity |
| Apply: contact fields | 5 Your details (address, email, phone) |
| Apply: disclosures | NONE (only "By joining, you agree to the Terms and the Privacy Policy." on Waitlist) |
| Pending | 6 Application pending; 7 Not approved |
| Issue / Vault create / register | 8 Set up your card (4 steps: approved, create card, set up vault, add funds) |
| Fund | Card 4 Add funds (sheet) |
| Card details: funds, held, vault total | Card 1 |
| Card details: spendable, credit, holds with reasons, pending deposits with time | NONE (only "Held $37.40 · Vault total $450.00" and "Includes $12.00 of refunds, for card purchases only") |
| Card number reveal | NONE (eye icon next to "Card •••• 4821" only) |
| Lock / unlock | Card 1 (toggle row), Card 2 Card locked (toggle on, amber note) |
| Replace | Card 6 (sheet) |
| Transactions | Card 1 (5 rows), Card 5 Transaction (detail sheet) |
| Decline reason | NONE (declined row shows only "Declined · 1 Dec", red X badge, struck-through amount) |
| Caps | NONE |
| Withdraw (fast, co-signed) | Button "Withdraw" on Card 1; Card 3 Withdrawal waiting (info banner). No withdraw sheet. |
| Independent withdrawal | NONE (Card 3 banner is a 5-minute hold, a different mechanism) |
| Recovery | NONE |

Use the wallet's existing components for every flow marked NONE.

## Shared shell (every mobile artboard)

- 402 px wide, bg `#FDFDFD`, font Sen (system-ui fallback), Phosphor-style 256-viewBox icons.
- Status bar (9:41), Header row (padding 16, gap 16): 40x40 gradient avatar button (radius 12), Search field (bg `#F4F4F6`, radius 12), two 40x40 icon buttons (scan QR, bell).
- Floating tab bar: 370x64 pill at left 16, bg `#F4F4F6`, radius 999, shadow `#00000026 0 8 24`, 5 slots (home, wallet, **Card** active as gradient pill with icon + label "Card", savings coins, history). Card is a tab here: position 3.
- Content frame: column, gap 24, padding 8 16 120 (bottom space for the tab bar).

## Tokens

- Gradient primary: `#5762EA`, `linear-gradient(90deg, #6656EB, #4A6BE8)`.
- Text `#1D1E21`, muted `#6A6B71`, surface `#F4F4F6`, border/neutral chip `#E8E8EB`, page `#FDFDFD`.
- Success `#1C7A47` on `#E2F4EA` / `#D7F0E2`. Info `#3F4AC9` on `#E3E5FC`. Warn `#805900` on `#F6EDC9`. Error `#A93232` on `#FADCDC`.
- Sheet overlay `#07070780`; sheet bg `#FFFFFF`, top radius 24, padding 12 16 40, gap 20, grabber 40x4 `#E8E8EB`.
- Type: H1 32/38 w600 ls -0.5; subtitle 16/24 `#6A6B71`; label 14/18 w600; row title 16/19 w600; row sub 13/16 muted; body 15/21; note 13/18; balance 48/58 w600 with cents 17/20 muted.
- Radii: card/list surface 16, input 12 (h 48), button pill 999 (h 48), info banner 12.

## Shared patterns (compact JSX)

- Primary button: `<div h48 w100% radius999 gradient center>text 16/20 w500 white</div>`. Secondary: same with bg `#E8E8EB`, text `#1D1E21`. Destructive (sheet): bg `#FADCDC`, text `#A93232`.
- Field: label (14 w600) + box `h48 radius12 bg #F4F4F6 border 1px #E8E8EB padding-x 16`, placeholder 16 muted, value 16 w500 `#1D1E21`; select adds chevron-down 18. Error: border `#A93232` + helper 13 `#A93232`.
- List card: `bg #F4F4F6 radius16 padding-x16`, rows `padding-y12 gap16 border-bottom 1px #E8E8EB` = 40 px leading icon (circle `#E8E8EB`, done `#D7F0E2` with check, current = 12-radius gradient square with white icon) + title/sub column + trailing.
- Banner: `radius12 padding 12 16 gap12`, 20 px icon + text. Variants info/success/warn.
- Toggle: 44x26, off `#E8E8EB`, on gradient with knob right; knob 20 white, shadow.
- Card art: 300x189 radius 16 bg `#181818`, blurred ellipse blobs (`#4D3589 #0025CE #6657EB #9907FF`), text "zk.money" 20 w600, PAN "•••• 4821" 18 w600 ls 1, "VIRTUAL" 11 `#FFFFFFB3`, "VISA" 14 w700; locked variant adds top-right pill (bg `#FFFFFF26`) with lock icon and "Locked" 12 w600.
- Transaction row: leading circle icon (storefront; refund = arrow-up-left-ish), status badge 22 px bottom-right (pending clock on `#E3E5FC`; declined X on `#FADCDC`), title merchant, sub "<Status> · <date>", trailing amount 16 w600 ("−$37.40", refund "+$12.00" in `#1C7A47`, declined struck-through muted).

## Per artboard

### Get a card / 1 Get a card
Card art (PAN "•••• •••• •••• ••••"). H1 "Spend from your private balance". Sub "A virtual Visa card funded from your zk.money balance. First, check that cards are available where you live." Field "Country of residence" (placeholder "Choose a country", chevron). Primary "Check availability".

### 2 Available
H1 "Cards are available in Mexico". Green-check list card (3 rows, body 15): "Pay online and in stores with Apple Pay and Google Pay" / "Funds stay in your own vault until you spend" / "Lock or replace the card at any time". Info banner: "To get a card, verify your identity with zkPassport on your phone. It takes about 3 minutes." Primary "Start".

### 3 Waitlist
H1 "Not available in the United States yet". Sub "Join the waitlist for early access when cards launch in your region." Fields Email (placeholder "you@example.com"), Region (value "United States", chevron). Note "By joining, you agree to the Terms and the Privacy Policy." Primary "Join the waitlist", secondary "Check another country".

### 4 Verify identity
H1 "Get your card", sub "Step 2 of 4". Steps list card: "Check your country" / "Mexico" (done); "Verify your identity" / "Scan your ID and take a selfie in zkPassport" (current); "Add your address" / "Where your card statements go"; "Wait for approval" / "Usually a few minutes". Neutral shield banner: "zkPassport reads your ID on your phone. Obsidion Labs keeps the verified identity record, and shares the details the card provider needs to approve your card." Primary with phone icon "Open zkPassport"; secondary "Back". (Desktop forwards by QR per requirements; not read.)

### 5 Your details
H1 "Your details", sub "Step 3 of 4". Success banner "Identity verified" / "Verified with zkPassport." Fields: "Home address" (placeholders "Street and number", "City", "Postal code"), "Email" (value "ana@example.com"), "Phone" (value "+52 55 1234", error state, helper "Enter the number with its country code, for example +52"). Primary "Submit application". Note: address is not in the Card System API (api.md has phone, email, country only).

### 6 Application pending
Gradient clock tile 56x56 radius 16 (centered). H1 centered "Application pending". Sub "The card provider is reviewing your application. We will notify you when it is approved. You can leave this screen." List card: "Application sent" / "Today, 14:02" (done); "Provider review" / "In progress" (current).

### 7 Not approved
H1 "Your application was not approved". Sub "The card provider could not approve your card. Your zk.money account and balance are not affected." Secondary "Back to Wallet".

### 8 Set up your card
H1 "You're approved. Let's set up your card.", sub "Step 2 of 4". Steps: "Application approved" / "Your card account is open" (done); "Create your card" / "A virtual Visa, ready in seconds" (current); "Set up your card vault" / "A private contract for card funds. Purchases and your withdrawals move funds out."; "Add funds" / "From your zk.money balance". Primary "Create my card".

### Card / 1 Card
Centered stack: "Card" + "•••• 4821" + eye icon (15 w500); balance "$412" 48 + ".60" 17; sub "Held $37.40 · Vault total $450.00" 14 w500 muted; card art; two buttons side by side gap 16: primary "Add funds" (plus icon), secondary "Withdraw" (arrow up-right icon). List card: row "Lock card" / "Blocks new purchases" with toggle; divider; row "Replace card" / "New number and a new vault" with chevron. Section header "Transactions" 18 w600 + "View all >" 14 w500. Rows: "Taquería El Califa" "Pending · Today, 14:15" "−$37.40"; "Amazon Mexico" "Settled · 6 Dec" "−$64.99"; "Uber" "Refund · 5 Dec" "+$12.00"; "OXXO" "Settled · 3 Dec" "−$8.25"; "Spotify" "Declined · 1 Dec" "−$5.99" (struck).

### 2 Card locked
Same, card art has the "Locked" pill; toggle on; row title "Card locked" / "New purchases are declined". Warn banner: "Recurring payments and purchases a merchant already authorized can still go through."

### 3 Withdrawal waiting
Same top; sub line "Includes $12.00 of refunds, for card purchases only". Info banner: title "Withdrawal on its way" / "$50.00 moves to your balance after 15:04. The vault holds each withdrawal for 5 minutes." (Dec 10 demo semantics; the signerless design has no hold for a co-signed withdrawal.)

### 4 Add funds (sheet)
Title "Add funds to your card" (24/30 w600) with close button 36 px circle. List card: "zk.money balance" "$1,284.50" trailing "From"; "Card vault •••• 4821" "$412.60" trailing "To". Label "Amount", input 72 px high radius 16 border `#6656EB` showing "50.00" 32 w600 and "USD" 16 muted. Under it "Available: $1,284.50" and chips "25%", "50%", "Max" (bg `#E8E8EB`, radius 999, 13 w600). Note "One private Aztec transaction from your balance to your card vault. Savings: withdraw to your balance first." Primary "Add $50.00".

### 5 Transaction (sheet)
Header: storefront circle, "Amazon Mexico" 18 w600, sub "AMZN MKTP MX"; amount "−$64.99" 34 w600 + status chip "Settled" (bg `#E2F4EA`, text `#1C7A47`, 12 w600). Divider. Key/value rows (label 14 muted, value 14 w600 right): Type "Sale", Date "6 Dec, 15:00", Merchant type "5942 · Book stores", Method "Online", Card "•••• 4821", Settled "8 Dec", Order "#702-1184023". Secondary "Report a problem".

### 6 Replace card (sheet)
Title "Replace your card?". Four check rows (15/21): "Card •••• 4821 stops working for good. This cannot be undone." / "You get a new card number and a new card vault." / "Your $450.00 stays in the old vault. You move it yourself, after the vault's withdrawal delay." / "Pending charges ($37.40 now) settle from the old vault." Destructive "Replace card", secondary "Cancel".

## Mismatches with the signerless design (design wins, requirements win over Paper)

- Replace: Paper says new vault. Requirements (user FR 14) and design section 5 keep the same Vault. Use: "You get a new card number. Your funds stay in the same vault."
- Withdraw: Paper's 5-minute hold is not in the design. Fast withdrawal is co-signed and instant on send. Independent withdrawal has `EXIT_DELAY` (25 h).
- Address step: not in the Card System API.
- Missing screens to build from existing components: disclosures, spendable/holds/pending deposits/credit, card number reveal, decline reason, caps with pending state, withdraw sheet, independent withdrawal, recovery, repay shortfall.
