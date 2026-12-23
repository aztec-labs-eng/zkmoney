# FAQ

Answers to common questions about zk.money.

_Entries marked "Draft" are not yet published and do not appear on the live site._

<p class="dlw-faq-group">Using zk.money</p>

- [What is zk.money?](#what-is-zk-money)
- [Is there a seed phrase? What if I lose my passkey?](#seed-phrase-and-lost-passkey)
- [Does zk.money charge fees?](#fees)
- [Which tokens can I use?](#which-tokens)
- [What is a paylink?](#what-is-a-payment-link)
- [How do I refund a paylink?](#refund-a-payment-link)
- [Can I receive money from someone who does not use zk.money?](#receive-from-non-users)
- [What if I send money to the wrong person?](#paid-the-wrong-person)
- [Is my tag private?](#is-my-tag-private)
- [Why doesn't this browser find my passkey?](#browser-cannot-find-passkey) <span class="dlw-doc-draft">Draft</span>

<p class="dlw-faq-group">How zk.money works</p>

- [Who can see my payments?](#who-can-see-my-payments)
- [What network is zk.money built on?](#network-and-tokens)
- [Can zk.money freeze my account or stop me withdrawing?](#can-zk-money-freeze-my-account)
- [Is this the same zk.money as before?](#same-zk-money-as-before)

## What is zk.money? {#what-is-zk-money}

zk.money is an open source, non-custodial wallet that is private by default. You can send and receive money privately, earn yield in [Savings](/docs/savings) and hold ETH in [Investments](/docs/investments).

Your payments and balance inside zk.money are private. Deposits and withdrawals are public on Ethereum. No zk.money service holds your keys or can move your money.

zk.money runs in a browser as a web wallet, or on your own computer as a [desktop app](/docs/desktop-app).

## Is there a seed phrase? What if I lose my passkey? {#seed-phrase-and-lost-passkey}

No. Your [passkey](/docs/glossary#passkey) takes the place of a seed phrase. If your password manager syncs your passkey, your other devices have a copy.

If you lose every passkey, you lose the wallet. zk.money holds no copy and cannot recover it. Add a [backup passkey](/docs/passkeys#backup-passkeys) so you have a second way in.

## Does zk.money charge fees? {#fees}

zk.money pays the network fees for up to 100 of your transactions a day, so payments inside zk.money are free.

A deposit costs $0.40 and a withdrawal costs $0.20. zk.money deducts each fee from the amount you deposit or withdraw.

Your first deposit also claims your [tag](/docs/glossary#tag). zk.money asks for $1 if you keep a random tag, or $5 if you choose your own. Part of that deposit pays for registration, and the rest becomes your opening balance.

[Fees](/docs/fees) lists every fee, including fees for ETH in Investments and when a chosen tag is free.

## Which tokens can I use? {#which-tokens}

You can deposit DAI, USDC or USDT from Ethereum, or USDC and USDT from other networks such as Base and Arbitrum. zk.money swaps USDC and USDT to DAI when they arrive. ETH goes to [Investments](/docs/investments).

You can withdraw to Ethereum as DAI, USDC, USDT or ETH, or to another network as USDC or USDT. See [Deposit](/docs/deposit) and [Withdraw](/docs/withdraw).

## What is a paylink? {#what-is-a-payment-link}

A [paylink](/docs/glossary#payment-link) is a link that holds money. You lock an amount and share the link. Anyone who has the link can claim the money, so share it only with the person you are paying.

Until someone claims the money, you can take it back. A [request link](/docs/glossary#payment-request) does the opposite. It asks someone to pay you and holds no money. See [Send and receive](/docs/send-and-receive).

## How do I refund a paylink? {#refund-a-payment-link}

Cancel the paylink before it expires, or reclaim it after it expires. You can do either only until someone claims the money. If someone claims it while you cancel, whichever transaction is confirmed first counts.

[Send and receive](/docs/send-and-receive) explains the timing and what a refund needs.

## Can I receive money from someone who does not use zk.money? {#receive-from-non-users}

Yes. They can send DAI, USDC or USDT from any wallet or exchange to one of your [deposit addresses](/docs/glossary#deposit-address). The money arrives in your private balance. Use each deposit address once.

You can also send them a [request link](/docs/glossary#payment-request), or they can pay your [tag](/docs/glossary#tag), like `bob.zk.money`, from an Ethereum wallet. See [Send and receive](/docs/send-and-receive#receive).

## What if I send money to the wrong person? {#paid-the-wrong-person}

Payments are final. Check the recipient zk.money shows before you confirm. To pay someone you are not sure of, send a [paylink](/docs/glossary#payment-link) instead. If they never claim it, you can take the money back.

## Is my tag private? {#is-my-tag-private}

No. Your [tag](/docs/glossary#tag), like `bob.zk.money`, is public so people can pay and message you. It does not show your balance or payments. The deposit that registers your tag is public on Ethereum, including the wallet that paid for it. See [Privacy](/docs/privacy).

## Why doesn't this browser find my passkey? <span class="dlw-doc-draft">Draft</span> {#browser-cannot-find-passkey}

A browser can offer only a [passkey](/docs/glossary#passkey) it can reach. If it cannot reach yours, it usually shows a QR code. Scan the QR code with the phone that holds your passkey. A passkey in Google Password Manager also needs Chrome signed in to the same Google account.

[Problems at sign-in](/docs/passkey-troubleshooting#sign-in-problems) covers each case.

## Who can see my payments? {#who-can-see-my-payments}

Payments inside zk.money are private. Only the recipient sees the amount, your tag and any note you add. Your balance is never public.

Deposits and withdrawals are public on Ethereum, like every Ethereum transaction. Your tag and the addresses behind it are public too. The [Privacy](/docs/privacy) page sets out what each party can see.

## What network is zk.money built on? {#network-and-tokens}

zk.money runs on the [Aztec Network](/docs/glossary#aztec-network), a network built on Ethereum that keeps amounts and balances private. Transactions on the Aztec Network settle on Ethereum.

Your device creates the proof for each of your transactions. No zk.money service can sign a transaction for you.

## Can zk.money freeze my account or stop me withdrawing? {#can-zk-money-freeze-my-account}

No. Only your passkey can move your money. A zk.money service can go down or refuse to help, but you can still withdraw your balance. [Exiting zk.money](/docs/exit) shows how.

Nobody can freeze your money on demand. A [freeze](/docs/glossary#freeze) can happen only after the Aztec Network moves to a new version, and it stops new deposits only. See [Services and risks](/docs/trust).

## Is this the same zk.money as before? {#same-zk-money-as-before}

No. The name is the same, but this is a new product. The original zk.money ran on Aztec Connect, which shut down in March 2024. Its accounts and balances do not carry over, so you need a new account and a new passkey.
