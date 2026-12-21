// The seller's routes, as an Express router: one free route (/health) and one paid route (POST /paid). Kept apart
// from server.mjs so the tests can run them against a stand-in facilitator, without a network.
// server.mjs creates the Express app and mounts this router. Not named app.mjs or index.mjs: hosts such as Vercel
// take app.*, index.* and server.* (also under src/) as the entrypoint, and the entrypoint must import express.
//
// The route answers 400 to a body without `text`. The payment middleware has verified the payment by then, and it
// does not settle it because the answer is 400 or above: that is the request wasit.config.json declares invalid
// (its `reject` case), which Wasit's check X402-11 sends to prove that a refused request is not charged.
// Note: @x402/express settles every answer below 400, redirects included. Refuse with 4xx or 5xx only.
import express from "express";
import { paymentMiddlewareFromConfig } from "@x402/express";
import { ExactStellarScheme } from "@x402/stellar/exact/server";

export const PRICE = "$0.01"; // keep it low: on mainnet the run pays it with your own funds
export const LIFETIME_SECONDS = 60; // how long a signed payment stays valid (maxTimeoutSeconds); X402-11 needs 30 to 300
export const ROUTE = "/paid";

export function createRoutes({ facilitatorClient, network, payTo }) {
  const router = express.Router();

  // Free: Wasit waits for this address before a run (service.ready in wasit.config.json).
  router.get("/health", (_req, res) => res.json({ ok: true, network }));

  router.use(
    paymentMiddlewareFromConfig(
      {
        [`POST ${ROUTE}`]: {
          accepts: { scheme: "exact", price: PRICE, network, payTo, maxTimeoutSeconds: LIFETIME_SECONDS },
        },
      },
      facilitatorClient,
      [{ network, server: new ExactStellarScheme() }],
    ),
  );

  // Paid. Replace this with what your service sells; keep a 4xx answer for a request it must refuse.
  // Sells text statistics: word count, characters, reading time and a URL slug, all computed here.
  router.post(ROUTE, express.json({ limit: "16kb" }), (req, res) => {
    const text = req.body?.text;
    if (typeof text !== "string" || text.trim() === "" || text.length > 10000) {
      return res.status(400).json({ error: "text is required (a string of 1 to 10000 characters)" });
    }
    return res.json({ ...analyzeText(text), network });
  });

  // A body that is not JSON, or too large, gets a short JSON error (no stack trace). An error answer is never settled.
  router.use((error, _req, res, _next) => {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 ? error.status : 500;
    res.status(status).json({ error: status === 500 ? "internal error" : "bad request" });
  });

  return router;
}

export const WORDS_PER_MINUTE = 200;

export function analyzeText(text) {
  const words = text.trim().split(/\s+/u).length;
  const slug = text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "") // drop accents: "é" -> "e"
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/, "");
  return {
    words,
    characters: [...text].length,
    charactersNoSpaces: [...text.replace(/\s/gu, "")].length,
    sentences: (text.match(/[^.!?]+[.!?]+|[^.!?]*\S[^.!?]*$/gu) ?? []).length,
    readingTimeMinutes: Math.max(1, Math.ceil(words / WORDS_PER_MINUTE)),
    slug,
  };
}
