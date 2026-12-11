import { createApp } from "./app.js";
import { env } from "./config/env.js";

const app = createApp();

app.listen(env.PORT, () => {
  console.log(`[rag-why-api] listening on http://localhost:${env.PORT}`);
});
