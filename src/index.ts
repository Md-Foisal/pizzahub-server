import app from "./app.js";
import { config } from "./lib/config.js";

// on vercel the app runs as a function, locally we start a normal server
if (!process.env.VERCEL) {
  app.listen(config.port, () => {
    console.log(`PizzaHub API running on port ${config.port}`);
  });
}

export default app;
