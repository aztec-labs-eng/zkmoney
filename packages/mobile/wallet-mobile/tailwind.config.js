/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./App.{js,jsx,ts,tsx}", "./src/**/*.{js,jsx,ts,tsx}"],
  presets: [require("nativewind/preset")],
  theme: {
    extend: {
      colors: {
        "primary": "#6436b4",

        "dark-active-tab": "#d1c2ff",
        "dark-active-tab-strip": "#6d4ec7",

        "dark-link": "#a180ff",
        "dark-link-hover": "#b89fff",

        "dark-checkbox": "#7c5dde",
        "dark-checkbox-hover": "#8263e6",
      },
      // Note: React Native doesn't support all CSS properties
      // backgroundImage gradients will need to be handled differently
      // keyframes and animations may need alternative implementations
    },
  },
  plugins: [],
}
