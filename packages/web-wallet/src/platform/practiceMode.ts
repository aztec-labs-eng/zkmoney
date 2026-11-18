export const signupDemoEnabled = import.meta.env.VITE_SIGNUP_DEMO === "true"
export const isPracticeWallet =
  signupDemoEnabled &&
  typeof location !== "undefined" &&
  location.pathname === "/" &&
  location.search === "?=demo"
