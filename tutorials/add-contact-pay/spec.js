export default {
  title: { text: "Add a contact. Pay them.", sub: "Find a @tag, save it, send money privately", dur: 3.0 },
  outro: { text: "Contacts make private payments easy", sub: "Try it: Contacts → Add contact → Send", dur: 3.2 },
  poster: "pay-sent",
  defaultZoom: 1,
  noZoomFrom: "home",
  beats: {
    home: { caption: "Your wallet, private by default", capPos: "bottom", hold: 0.8 },
    contacts: { caption: "Contacts keep the people you pay", capPos: "bottom" },
    "search-result": { caption: "Search any @tag — the registry resolves it", capPos: "bottom" },
    "detail-unsaved": { caption: "Not a contact yet — one tap saves it", capPos: "bottom" },
    "detail-saved": { caption: "Saved — ready to send or request", capPos: "bottom" },
    "pay-amount": { caption: "Send money straight to their tag", capPos: "bottom" },
    "pay-form": { caption: "Amount, plus a note they'll see", capPos: "bottom" },
    "pay-confirm": { caption: "Review before it goes out", capPos: "bottom" },
    "pay-working": { caption: "Confirm with passkey — proven privately", capPos: "bottom", badge: "Sped up", speed: 3, cursor: false },
    "pay-sent": { caption: "Sent — and it lands in their notifications", capPos: "bottom", hold: 1.2 },
  },
}
