/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,jsx,ts,tsx}"],
  theme: {
    extend: {
      colors: {
        "secondary-text": "#C2BFBF",
        "card-bg": "rgba(255,255,255,0.05)",
        "icon-bg": "rgba(255,255,255,0.2)",
        "overlay": "rgba(3,3,3,0.85)",
        "surface": "#202020",
        "surface-inner": "#1f2120",
        "muted": "#565656",
      },
      borderRadius: {
        card: "12px",
        pill: "999px",
        sheet: "24px",
      },
      boxShadow: {
        icon: "0 0 17px 5px rgba(0,0,0,0.1)",
        sheet: "0 0 7.5px rgba(0,0,0,0.5)",
      },
      fontFamily: {
        sans: ["Inter", "sans-serif"],
      },
      keyframes: {
        "slide-up": {
          "0%": { transform: "translateY(100%)" },
          "100%": { transform: "translateY(0)" },
        },
        "fade-in": {
          "0%": { opacity: "0" },
          "100%": { opacity: "1" },
        },
      },
      animation: {
        "slide-up": "slide-up 300ms ease-out",
        "fade-in": "fade-in 200ms ease-out",
      },
    },
  },
  plugins: [],
}
