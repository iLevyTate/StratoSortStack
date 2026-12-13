module.exports = {
  plugins: {
    '@tailwindcss/postcss': {},
    autoprefixer: {},
    ...(process.env.NODE_ENV === 'production'
      ? {
          cssnano: {
            options: { discardComments: { removeAll: true } }
          }
        }
      : {})
  }
};
