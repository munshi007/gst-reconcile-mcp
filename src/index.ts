import { createApp } from "./app.js";

const port = parseInt(process.env.PORT || "8080", 10);
const httpServer = createApp().listen(port, () => {
  console.log(`gst-reconcile-mcp listening on :${port} (POST /mcp, GET /health)`);
});

// Cloud Run sends SIGTERM before stopping the container
process.on("SIGTERM", () => {
  httpServer.close(() => process.exit(0));
});
