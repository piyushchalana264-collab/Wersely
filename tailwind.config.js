/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: '#201A17',
        paper: '#FAF6EF',
        accent: { DEFAULT: 'rgb(var(--accent-rgb) / <alpha-value>)', soft: 'rgb(var(--accent-soft-rgb) / <alpha-value>)' },
        gold: '#C9A227',
      },
      fontFamily: {
        sans: ['"Source Sans 3"', 'ui-sans-system', 'system-ui', 'sans-serif'],
        display: ['"Newsreader"', 'Georgia', 'serif'],
      },
      boxShadow: {
        card: '0 1px 2px rgba(11,13,18,.05), 0 8px 24px -12px rgba(11,13,18,.14)',
        lift: '0 2px 4px rgba(11,13,18,.06), 0 20px 40px -16px rgba(109,75,216,.28)',
      },
    },
  },
  plugins: [],
};
