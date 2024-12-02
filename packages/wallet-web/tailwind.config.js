/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./index.html", "./src/**/*.{js,jsx,ts,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        primary: "#6436b4",

        "dark-active-tab": "#d1c2ff",
        "dark-active-tab-strip": "#6d4ec7",

        "dark-link": "#a180ff",
        "dark-link-hover": "#b89fff",

        "dark-checkbox": "#7c5dde",
        "dark-checkbox-hover": "#8263e6",
      },
      backgroundImage: {
        "dark-btn": "linear-gradient(180deg, #6b56ba, #3c2a84)",
        "dark-btn-hover": "linear-gradient(180deg, hsl(253 42% 55% / 1), hsl(252 52% 36% / 1))",
      },
    },
  },
  plugins: [],
};
