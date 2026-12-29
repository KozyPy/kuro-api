/**
 * Kuro API — entry point.
 * Exports the Express app for Vercel / any Node host and listens when run directly.
 */
const app = require("./src/app");

const PORT = process.env.PORT || 3000;

if (require.main === module) {
  app.listen(PORT, () => console.log(`kuro-api listening on :${PORT}`));
}

module.exports = app;
