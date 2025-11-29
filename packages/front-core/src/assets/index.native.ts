// React Native asset exports using require()
// This file is automatically used by Metro bundler for React Native

const img = require("./qrcode.png")
const ethLogo = require("./eth.png")
const daiLogo = require("./dai.png")
const usdcLogo = require("./usdc.png")
// SVG files need to be handled differently in React Native, using PNG fallbacks
// const aztecLogoDark = require("./aztecLogoDark.svg")
// const aztecLogoLight = require("./aztecLogoLight.svg")
const shieldSwapLogo = require("./shieldswap.jpg")
const mach34Logo = require("./mach34.png")
const unknownLogo = require("./unknown.png")
const nemiLogo = require("./nemi-logo.png")
const humanTechLogo = require("./human-tech-logo.png")
const ravenHouseLogo = require("./raven-house-logo.png")
const zkSnacksLogo = require("./zksnacks.png")
const aztecscanLogo = require("./aztecscan.png")
const somethingHappenedLogo = require("./somethinghappened.png")
const aztecRandomLogo = require("./aztec-random.png")
const nukePXEImage = require("./nuke-pxe.png")

// Import obsidion logos from the native version
const {
  obsidionLogoDark,
  obsidionLogoLight,
  obsidionLogoDark2,
  obsidionLogoLight2,
  obsidionLogoDark3,
  walletLogo,
} = require("./obsidionLogos/index.native")

export {
  img,
  ethLogo,
  daiLogo,
  usdcLogo,
  // aztecLogoDark,
  // aztecLogoLight,
  obsidionLogoDark,
  obsidionLogoLight,
  obsidionLogoDark2,
  obsidionLogoLight2,
  obsidionLogoDark3,
  walletLogo,
  shieldSwapLogo,
  mach34Logo,
  unknownLogo,
  nemiLogo,
  humanTechLogo,
  ravenHouseLogo,
  zkSnacksLogo,
  aztecscanLogo,
  somethingHappenedLogo,
  aztecRandomLogo,
  nukePXEImage,
}
