// Anchor Finder: from a home domain or an asset (CODE:ISSUER), read the anchor's stellar.toml and its SEP-6 and
// SEP-24 /info, and answer what it offers: its currencies, its services, and which assets it deposits and withdraws.
// Every URL fetched comes from the buyer or from a stellar.toml someone else wrote, so each host is checked first:
// https only, a public hostname, never an address on a private network.
import dns from "node:dns";
import net from "node:net";
import { StellarToml, StrKey } from "@stellar/stellar-sdk";

const HORIZON = { "stellar:testnet": "https://horizon-testnet.stellar.org", "stellar:pubnet": "https://horizon.stellar.org" };
const PASSPHRASE_NAMES = {
  "Public Global Stellar Network ; September 2015": "stellar:pubnet",
  "Test SDF Network ; September 2015": "stellar:testnet",
};
const TIMEOUT_MS = 8000;
const MAX_INFO_BYTES = 200_000;
const MAX_CURRENCIES = 50;
const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const ASSET_CODE = /^[A-Za-z0-9]{1,12}$/;

// A refusal the buyer is not charged for: the route answers it with `status`.
export class AnchorError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function isPrivateAddress(address) {
  if (net.isIPv4(address)) {
    const [a, b] = address.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  const v6 = address.toLowerCase();
  if (v6.startsWith("::ffff:")) return isPrivateAddress(v6.slice(7));
  return v6 === "::" || v6 === "::1" || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || v6.startsWith("ff");
}

// shortcut: checks the DNS answer before the fetch, so a host that changes its answer in between (DNS rebinding)
// could still reach a private address; pin the resolved address in the HTTP client if this ever runs next to
// internal services.
async function assertPublicHost(hostname) {
  const host = hostname.toLowerCase();
  if (!HOSTNAME.test(host) || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    throw new AnchorError(400, `not a public domain: ${hostname}`);
  }
  let addresses;
  try {
    addresses = await dns.promises.lookup(host, { all: true });
  } catch {
    throw new AnchorError(404, `the domain ${host} does not resolve`);
  }
  if (addresses.length === 0 || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new AnchorError(400, `the domain ${host} points to a private network`);
  }
  return host;
}

async function assertPublicUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) return null;
  try {
    await assertPublicHost(url.hostname);
  } catch {
    return null;
  }
  return url;
}

export function parseRequest(body) {
  const domain = typeof body?.domain === "string" ? body.domain.trim().toLowerCase().replace(/\.$/, "") : undefined;
  const asset = typeof body?.asset === "string" ? body.asset.trim() : undefined;
  if (Boolean(domain) === Boolean(asset)) {
    throw new AnchorError(400, 'send one of "domain" (for example "testanchor.stellar.org") or "asset" ("CODE:ISSUER")');
  }
  if (domain) {
    if (!HOSTNAME.test(domain)) throw new AnchorError(400, `not a domain name: ${body.domain}`);
    return { domain };
  }
  const [code, issuer, extra] = asset.split(":");
  if (extra !== undefined || !ASSET_CODE.test(code ?? "") || !StrKey.isValidEd25519PublicKey(issuer ?? "")) {
    throw new AnchorError(400, 'asset must be "CODE:ISSUER", with a code of 1 to 12 letters or digits and a G... issuer');
  }
  return { asset: { code, issuer } };
}

async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > MAX_INFO_BYTES) throw new Error("answer too large");
  return JSON.parse(text);
}

async function issuerHomeDomain({ code, issuer }, network) {
  let account;
  try {
    account = await getJson(`${HORIZON[network]}/accounts/${issuer}`);
  } catch (error) {
    if (error.message === "HTTP 404") throw new AnchorError(404, `the issuer ${issuer} does not exist on ${network}`);
    throw new AnchorError(502, "Horizon did not answer");
  }
  if (!account.home_domain) throw new AnchorError(404, `the issuer of ${code} sets no home domain`);
  return account.home_domain.toLowerCase();
}

function pickAssets(section) {
  if (!section || typeof section !== "object") return {};
  const picked = {};
  for (const [code, info] of Object.entries(section).slice(0, MAX_CURRENCIES)) {
    if (!info || typeof info !== "object") continue;
    picked[code] = {
      enabled: info.enabled === true,
      minAmount: info.min_amount ?? null,
      maxAmount: info.max_amount ?? null,
      feeFixed: info.fee_fixed ?? null,
      feePercent: info.fee_percent ?? null,
      authenticationRequired: info.authentication_required ?? null,
    };
  }
  return picked;
}

async function transferInfo(server) {
  if (typeof server !== "string") return null;
  const url = await assertPublicUrl(server);
  if (!url) return { server, error: "not a public https address" };
  try {
    const info = await getJson(`${url.href.replace(/\/$/, "")}/info`);
    return { server, deposit: pickAssets(info.deposit), withdraw: pickAssets(info.withdraw) };
  } catch (error) {
    return { server, error: `the /info did not answer (${error.message})` };
  }
}

const text = (value) => (typeof value === "string" ? value : null);

export async function findAnchor(request, network) {
  const domain = await assertPublicHost(request.domain ?? (await issuerHomeDomain(request.asset, network)));
  let toml;
  try {
    toml = await StellarToml.Resolver.resolve(domain, { timeout: TIMEOUT_MS });
  } catch {
    throw new AnchorError(404, `no readable stellar.toml at https://${domain}/.well-known/stellar.toml`);
  }
  const currencies = (Array.isArray(toml.CURRENCIES) ? toml.CURRENCIES : [])
    .filter((c) => !request.asset || (c.code === request.asset.code && c.issuer === request.asset.issuer))
    .slice(0, MAX_CURRENCIES)
    .map((c) => ({
      code: text(c.code),
      issuer: text(c.issuer),
      status: text(c.status),
      anchored: c.is_asset_anchored === true,
      anchorAssetType: text(c.anchor_asset_type),
      anchorAsset: text(c.anchor_asset),
      name: text(c.name),
    }));
  const [sep6, sep24] = await Promise.all([transferInfo(toml.TRANSFER_SERVER), transferInfo(toml.TRANSFER_SERVER_SEP0024)]);
  return {
    domain,
    organization: { name: text(toml.DOCUMENTATION?.ORG_NAME), url: text(toml.DOCUMENTATION?.ORG_URL) },
    network: PASSPHRASE_NAMES[toml.NETWORK_PASSPHRASE] ?? text(toml.NETWORK_PASSPHRASE),
    currencies,
    services: {
      sep6: text(toml.TRANSFER_SERVER),
      sep10: text(toml.WEB_AUTH_ENDPOINT),
      sep12: text(toml.KYC_SERVER),
      sep24: text(toml.TRANSFER_SERVER_SEP0024),
      sep31: text(toml.DIRECT_PAYMENT_SERVER),
      sep38: text(toml.ANCHOR_QUOTE_SERVER),
    },
    transfer: { sep6, sep24 },
  };
}
