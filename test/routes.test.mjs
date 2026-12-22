// The money path of the paid route, against a stand-in facilitator that counts what it is asked to settle.
// Offline: nothing leaves this machine, nothing is signed.
import test from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns";
import { Keypair, StellarToml } from "@stellar/stellar-sdk";
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import express from "express";
import { LIFETIME_SECONDS, ROUTE, createRoutes } from "../src/routes.mjs";
import { AnchorError, findAnchor, isPrivateAddress } from "../src/anchor.mjs";

// A stand-in anchor, so the tests never reach DNS, Horizon or a real stellar.toml.
const ISSUER = Keypair.random().publicKey();
const NO_DOMAIN_ISSUER = Keypair.random().publicKey();
const TOML = {
  NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  DOCUMENTATION: { ORG_NAME: "Example Anchor", ORG_URL: "https://anchor.example.com" },
  TRANSFER_SERVER: "https://db.private.test/sep6", // points inside a private network: must not be fetched
  TRANSFER_SERVER_SEP0024: "https://anchor.example.com/sep24",
  KYC_SERVER: "https://anchor.example.com/kyc",
  CURRENCIES: [
    { code: "USDC", issuer: ISSUER, status: "live", is_asset_anchored: true, anchor_asset_type: "fiat", anchor_asset: "USD" },
    { code: "SRT", issuer: Keypair.random().publicKey(), status: "test" },
  ],
};
const SEP24_INFO = {
  deposit: { USDC: { enabled: true, min_amount: 1, max_amount: 10, fee_fixed: 0.5 } },
  withdraw: { USDC: { enabled: false } },
};
const fetched = [];
dns.promises.lookup = async (host) =>
  [{ address: host.endsWith(".private.test") ? "10.0.0.5" : "203.0.113.10", family: 4 }];
StellarToml.Resolver.resolve = async (domain) => {
  if (domain === "anchor.example.com") return TOML;
  throw new Error("not found");
};
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = String(input);
  if (url.startsWith("http://127.0.0.1")) return realFetch(input, init);
  fetched.push(url);
  if (url === "https://anchor.example.com/sep24/info") return Promise.resolve(Response.json(SEP24_INFO));
  if (url === `https://horizon-testnet.stellar.org/accounts/${ISSUER}`) return Promise.resolve(Response.json({ home_domain: "anchor.example.com" }));
  if (url === `https://horizon-testnet.stellar.org/accounts/${NO_DOMAIN_ISSUER}`) return Promise.resolve(Response.json({}));
  return Promise.resolve(new Response("not found", { status: 404 }));
};

const USDC = {
  "stellar:testnet": "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
  "stellar:pubnet": "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
};

function standInFacilitator(network) {
  const calls = { verify: 0, settle: 0 };
  const payer = Keypair.random().publicKey();
  return {
    calls,
    async getSupported() {
      return { kinds: [{ x402Version: 2, scheme: "exact", network, extra: { areFeesSponsored: true } }], extensions: [], signers: {} };
    },
    async verify() {
      calls.verify += 1;
      return { isValid: true, payer };
    },
    async settle() {
      calls.settle += 1;
      return { success: true, transaction: "stand-in-transaction", network, payer };
    },
  };
}

async function withSeller(network, run) {
  const payTo = Keypair.random().publicKey();
  const facilitator = standInFacilitator(network);
  const app = express().use(createRoutes({ facilitatorClient: facilitator, network, payTo })); // as server.mjs does
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${server.address().port}${ROUTE}`;
  try {
    await run({ url, payTo, facilitator });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function challenge(url) {
  const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(response.status, 402);
  return decodePaymentRequiredHeader(response.headers.get("payment-required"));
}

async function pay(url, required, body, contentType = "application/json") {
  const payload = { x402Version: 2, accepted: required.accepts[0], resource: required.resource, payload: { transaction: "AAAA" } };
  return fetch(url, {
    method: "POST",
    headers: { "content-type": contentType, "payment-signature": encodePaymentSignatureHeader(payload) },
    body,
  });
}

for (const network of ["stellar:testnet", "stellar:pubnet"]) {
  test(`${network}: the 402 asks for the configured payTo, network, USDC and lifetime`, async () => {
    await withSeller(network, async ({ url, payTo, facilitator }) => {
      const required = await challenge(url);
      assert.equal(required.accepts.length, 1);
      const [offer] = required.accepts;
      assert.equal(offer.scheme, "exact");
      assert.equal(offer.network, network);
      assert.equal(offer.payTo, payTo);
      assert.equal(offer.asset, USDC[network]);
      assert.equal(offer.amount, "100000");
      assert.equal(offer.maxTimeoutSeconds, LIFETIME_SECONDS);
      assert.deepEqual(facilitator.calls, { verify: 0, settle: 0 });
    });
  });
}

test("a valid request with a payment is answered 200 and settled once", async () => {
  await withSeller("stellar:testnet", async ({ url, facilitator }) => {
    const response = await pay(url, await challenge(url), JSON.stringify({ domain: "anchor.example.com" }));
    assert.equal(response.status, 200);
    const answer = await response.json();
    assert.equal(answer.organization.name, "Example Anchor");
    assert.equal(answer.network, "stellar:testnet");
    assert.equal(answer.currencies.length, 2);
    assert.equal(answer.services.sep12, "https://anchor.example.com/kyc");
    assert.deepEqual(answer.transfer.sep24.deposit.USDC, {
      enabled: true, minAmount: 1, maxAmount: 10, feeFixed: 0.5, feePercent: null, authenticationRequired: null,
    });
    assert.equal(answer.transfer.sep24.withdraw.USDC.enabled, false);
    assert.match(answer.transfer.sep6.error, /not a public/);
    assert.ok(!fetched.some((url) => url.includes("private.test")), "a private address was fetched");
    assert.deepEqual(facilitator.calls, { verify: 1, settle: 1 });
  });
});

const refused = [
  ["the reject case (no domain)", JSON.stringify({ note: "no domain here" }), "application/json", 400],
  ["both domain and asset", JSON.stringify({ domain: "anchor.example.com", asset: `USDC:${ISSUER}` }), "application/json", 400],
  ["a domain that is not a string", JSON.stringify({ domain: 42 }), "application/json", 400],
  ["localhost", JSON.stringify({ domain: "localhost" }), "application/json", 400],
  ["an IP address", JSON.stringify({ domain: "127.0.0.1" }), "application/json", 400],
  ["a domain on a private network", JSON.stringify({ domain: "db.private.test" }), "application/json", 400],
  ["an asset without an issuer", JSON.stringify({ asset: "USDC" }), "application/json", 400],
  ["a domain without stellar.toml", JSON.stringify({ domain: "empty.example.com" }), "application/json", 404],
  ["a body that is not JSON", "{not json", "application/json", 400],
  ["a body over 16 KB", JSON.stringify({ domain: "x".repeat(17 * 1024) }), "application/json", 413],
  ["a body that is not sent as JSON", "domain=anchor.example.com", "application/x-www-form-urlencoded", 400],
];
for (const [what, body, contentType, status] of refused) {
  test(`${what}: refused with ${status} after the payment is verified, and not settled`, async () => {
    await withSeller("stellar:testnet", async ({ url, facilitator }) => {
      const response = await pay(url, await challenge(url), body, contentType);
      assert.equal(response.status, status);
      assert.equal(facilitator.calls.verify, 1, "the payment was verified, so X402-11 has something to watch");
      assert.equal(facilitator.calls.settle, 0, "a refused request is not settled");
    });
  });
}

test("without a payment, the paid route answers 402 and the facilitator is not asked to settle", async () => {
  await withSeller("stellar:testnet", async ({ url, facilitator }) => {
    for (const path of ["", "/", "?x=1"]) {
      const response = await fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      assert.equal(response.status, 402, `POST ${ROUTE}${path}`);
    }
    assert.equal(facilitator.calls.settle, 0);
  });
});

test("/health is free", async () => {
  await withSeller("stellar:testnet", async ({ url }) => {
    const response = await fetch(url.replace(ROUTE, "/health"));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, network: "stellar:testnet" });
  });
});

test("an asset is traced to its issuer's home domain, and only that currency is listed", async () => {
  const answer = await findAnchor({ asset: { code: "USDC", issuer: ISSUER } }, "stellar:testnet");
  assert.equal(answer.domain, "anchor.example.com");
  assert.deepEqual(answer.currencies.map((c) => c.code), ["USDC"]);
  assert.equal(answer.currencies[0].anchorAsset, "USD");
});

test("an issuer without a home domain, or one Horizon does not know, is a 404", async () => {
  for (const issuer of [NO_DOMAIN_ISSUER, Keypair.random().publicKey()]) {
    await assert.rejects(findAnchor({ asset: { code: "USDC", issuer } }, "stellar:testnet"), (e) => e instanceof AnchorError && e.status === 404);
  }
});

test("private, loopback and link-local addresses are recognised", () => {
  for (const a of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "172.20.0.1", "192.168.1.1", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) {
    assert.ok(isPrivateAddress(a), a);
  }
  for (const a of ["203.0.113.10", "8.8.8.8", "172.32.0.1", "2001:4860:4860::8888"]) assert.ok(!isPrivateAddress(a), a);
});
