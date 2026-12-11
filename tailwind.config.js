/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./main.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        primary: "#39765B",
        sage: "#EAF2E8",
        cream: "#FFF9EF",
        pure: "#FFFFFF",
        darkgreen: "#26352C",
        secondary: "#8EAD91",
        hovergreen: "#2D6049",
        emergency: "#B42318"
      },
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', '"Noto Sans Telugu"', "sans-serif"]
      },
      boxShadow: {
        soft: "0 10px 30px -5px rgba(38, 53, 44, 0.08)",
        card: "0 4px 18px -2px rgba(38, 53, 44, 0.06)"
      }
    }
  },
  plugins: []
};
