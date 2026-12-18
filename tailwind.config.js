/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./main.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        primary: "#879B83",
        sage: "#E6EBDD",
        cream: "#F7F6F0",
        pure: "#FFFFFF",
        darkgreen: "#242923",
        secondary: "#B7C2B1",
        hovergreen: "#344B3A",
        emergency: "#B42318"
      },
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', '"Noto Sans Telugu"', '"Noto Sans Devanagari"', '"Noto Sans Tamil"', '"Noto Sans Kannada"', '"Noto Sans Malayalam"', '"Noto Sans Bengali"', "sans-serif"],
        serif: ['"DM Serif Display"', "Georgia", "serif"]
      },
      boxShadow: {
        soft: "0 18px 48px -20px rgba(36, 41, 35, 0.20)",
        card: "0 8px 24px -14px rgba(36, 41, 35, 0.18)"
      }
    }
  },
  plugins: []
};
