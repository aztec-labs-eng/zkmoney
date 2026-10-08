export default {
  title: { text: "Your account in a minute", sub: "Create a zk.money wallet: tag, passkey, first deposit", dur: 3.0 },
  outro: { text: "Your tag is your address", sub: "Try it: zk.money → claim a tag → deposit money", dur: 3.8, coins: true },
  poster: "home",
  music: "sting",
  defaultZoom: 1,
  noZoomFrom: "home",
  beats: {
    landing: { caption: "Start at zk.money", capPos: "bottom", hold: 2.2 },
    tag: { caption: "Choose your tag", capPos: "bottom", hold: 0.4 },
    // Still: the tick state holds for its caption time, then cuts to the
    // settled passkey sheet — the Continue click→busy→entrance tail is skipped.
    available: { caption: "Availability checks as you type", capPos: "bottom", kind: "still", dur: 2.4 },
    handoff: { skip: true },
    phone: { caption: "Secured with a passkey — no passwords, no seed phrase", capPos: "bottom", hold: 3.4 },
    "claim-entry": { caption: "zk.money picks up your reserved tag", capPos: "bottom", hold: 1.4 },
    claim: { caption: "A small deposit claims your tag", capPos: "bottom", hold: 1.6 },
    passkey: { caption: "Secure it with a passkey — no passwords", capPos: "bottom", hold: 3.6 },
    "reg-deposit": { caption: "Deposit money on L1 — DAI, USDC or USDT", capPos: "bottom", hold: 3.6 },
    funded: { caption: "Deposit in — the tag registers on-chain", capPos: "bottom", hold: 3.6 },
    home: { caption: "Money in — private by default", capPos: "bottom", hold: 3.8 },
  },
}
