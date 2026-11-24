// Proposed: the card that leads the sign-up sheet a closed prompt re-opens on Windows and Linux
// outside Google Chrome. Its title is PHONE_HELP_COPY.noPhone's; `noHybridBody` stands where this
// computer can't reach a phone.
export default {
  body:
    "Your wallet will then live on your phone. To use it on a computer later, you'll sign in by " +
    "scanning a QR code with your phone.",
  noHybridBody:
    "Your wallet will then live on your phone, and this computer won't be able to open it.",
  show: "Show QR code",
  qrLabel: "QR code that opens zk.money on your phone",
  copyFailed: "Couldn't copy. Select the address above and copy it.",
} as const
