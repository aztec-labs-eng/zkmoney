# Maintaining privacy hygiene

Payments inside zk.money are private, but money that enters or leaves zk.money crosses Ethereum in
public. These habits make deposits and withdrawals harder to link to each other or to you.

## When adding money

- Use each [deposit address](/docs/glossary#deposit-address) once. The Deposit screen makes a new
  address on every visit. A second payment to the same address lets anyone link the two payments.
- Send only the amount zk.money asks for in the first deposit. That deposit claims your tag,
  so the wallet that sends it and the amount are linked to the tag in public.
- Let a relayer move each deposit in. Selecting **Finish deposit** sends the deposit from your own
  Ethereum wallet, which links that wallet to the deposit in public.
- Expect the source of the money to see the deposit. If you send from an exchange account in
  your name, the exchange knows you added money to zk.money.

## When withdrawing

- Withdraw to a new Ethereum address that has never been used. zk.money can add a little ETH so the
  new address can pay network fees. See
  [Withdrawing to a fresh address](/docs/withdraw#fresh-address).
- Avoid an address already tied to you, such as an exchange account in your name. A withdrawal
  there is tied to you too.
- Avoid withdrawing the same amount soon after a deposit. Matching amounts close together can let
  someone guess that the two Ethereum addresses belong to you, even though no contract links
  them.

## Tags and shared computers

- Choose a tag that people do not already link to you, if that matters. A tag is public, and
  anyone who knows it can look up the addresses behind it, but not the balance or activity.
- Sign out on a computer other people use. The wallet keeps your secret key in the browser
  until sign-out, and anyone who has it can read the balance and activity. They still cannot move
  money.

[Privacy](/docs/privacy) explains what each party can see.
