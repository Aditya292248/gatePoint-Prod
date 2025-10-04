import express from "express";

const app = express();
const port = process.env.PORT ?? 3000;

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

export function startServer(): void {
  app.listen(port, () => {
    console.log(`Gateway listening on port ${port}`);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startServer();
}
