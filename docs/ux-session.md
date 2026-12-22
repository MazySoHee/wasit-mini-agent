# UX session: Wasit on Windows, from the first run to the result

My notes of my own sessions with Wasit 0.8.0: on 2026-12-21 with my first service, a text tool, from a fresh clone of the
starter to 11 passing payment checks and green CI; on 2026-12-22 with the service I submit, Anchor Finder (section 7). Every command is the one I ran; outputs are trimmed to the lines that matter.
No key appears here: only public `G...` addresses and transaction hashes.

**Setup:** Windows 11 Home (build 26300), Windows PowerShell 5.1, Node 24.21.0, npm 11.19.0, Git 2.56.0
(`core.autocrlf=true`). The project lives under a user folder with a space: `C:\Users\Adam Yazid\wasit-starter`.

## Timeline (UTC)

Times come from the chain, file times and CI; a range means I did not note the exact minute.

| Time | Step | Result |
| --- | --- | --- |
| before 09:28 | Clone, `npm ci`, `npm test` | 29/29 pass, 0 vulnerabilities |
| before 09:28 | Replace the paid route with my text tool | 32/32 offline tests pass |
| before 09:28 | Receiver account: fund and USDC trustline | ready |
| 09:28 | `wasit run --read-only --start` | X402-01 to 05 pass, 36 s |
| 09:30 | Payer account: fund and trustline | 0 USDC |
| 09:31–09:49 | First `wasit run --start` | **no-verdict**: payer has no USDC |
| 09:31–09:49 | Circle faucet | **refused**: rate limit, "2 hours" |
| 09:49 | Swap XLM for 1 USDC on the testnet DEX | done |
| 09:49 | `wasit run --start` from the wrong folder | stopped: `ENOENT` |
| 09:51 (payment), 09:53 (end) | `wasit run --start` from the starter folder | **X402-01 to 11 pass** |
| 10:01 | First push to GitHub | CI red: placeholder address (expected) |
| 10:03 | Pull request #1 | CI green, Wasit comment "conformant" |
| 10:20 | CI by hand, `testnet-full` | X402-01 to 11 pass |

## 1. The starter

```powershell
git clone https://github.com/wasit-labs/wasit-starter
cd wasit-starter
npm ci
npm test
```

```
found 0 vulnerabilities
ℹ tests 29
ℹ pass 29
ℹ fail 0
```

I had been warned that the test ".gitignore keeps .env out of git" can fail on Windows because of CRLF. It passed: the
starter's `.gitattributes` (`* text=auto eol=lf`) keeps the files LF.

## 2. My own service

I replaced `POST /paid` with a text tool that sells word count, characters, sentences, reading time and a slug,
computed in the service itself (no outside API). A body without `text`, an empty or non-string text, or one over
10,000 characters gets a 400, so it is never settled. In `wasit.config.json` I set the valid body
(`{ "text": "..." }`) and the reject case (`{ "note": "no text here" }`), and updated `test/routes.test.mjs`:
32/32 pass.

## 3. The receiver account

I made two testnet keypairs in Stellar Lab (payer and receiver), then set up the receiver with the key in the session
only:

```powershell
$env:STELLAR_PRIVATE_KEY = [System.Net.NetworkCredential]::new('', (Read-Host 'Receiver secret' -AsSecureString)).Password
npx -y @wasit-dev/cli@0.8.0 wallet status --role x402
```

```
npm warn ERESOLVE overriding peer dependency
npm warn While resolving: @stellar/mpp@0.7.1
npm warn Found: @stellar/stellar-sdk@16.4.1
... (about 40 lines of npm warnings)
√ Checking x402...
x402  GD46LNSWIJY4NNSEF77BDPRHZHVDB6BI7DVZRFO6GAGQHA75F3P3BYSI
    Not yet created on-chain. Run: wasit wallet fund --role x402
```

```powershell
npx -y @wasit-dev/cli@0.8.0 wallet fund --role x402
npx -y @wasit-dev/cli@0.8.0 wallet fund --role x402 --asset usdc
npx -y @wasit-dev/cli@0.8.0 wallet status --role x402
Remove-Item Env:STELLAR_PRIVATE_KEY
```

```
√ Funded: 10,000 XLM.
√ Trustline created.
x402  GD46LNSWIJY4NNSEF77BDPRHZHVDB6BI7DVZRFO6GAGQHA75F3P3BYSI
    USDC       0.0000000  (Circle testnet USDC)
    XLM        9999.9999900
```

Pasting the key into `Read-Host -AsSecureString` worked (the `*` appeared). The npm warnings look like an error the
first time; they changed nothing.

## 4. The free checks

I put the receiver address in `environments.testnet.pinned.payTo`, then:

```powershell
npx -y @wasit-dev/cli@0.8.0 run --read-only --start 2>&1 | Tee-Object testnet-readonly.txt
```

```
[service] seller ready on http://127.0.0.1:4413/paid (POST, $0.01, stellar:testnet, lifetime 60 s); payTo GD46LNSW...
Tier: read-only. The payment checks were not run, and nothing was signed.
  PASS  X402-01 ... X402-05
Result: 1 graded (exit 0).
```

36 seconds in all, seller start included. No `node` process was left behind.

## 5. The paid checks, and what got in the way

**First run: no-verdict.** The payer (`GAR65TAKMW7B6FHFYHGCBHYBYI5KSX4QHTQFPKUCFW5J6VFVXWHABR4Y`) had XLM and the
trustline but no USDC yet:

```
paid  x402  POST /paid: no-verdict
  Not graded: This run's payer holds less of CBIELTK6... than the advertised 100000 base units, so its payment
  cannot settle, and a refusal would say nothing about the target. Fund the payer (STELLAR_PRIVATE_KEY), then re-run.
  PASS  X402-01 ... X402-05
  ERROR  X402-06  Signature Resubmit Accepted
  SKIP  X402-07, X402-08, X402-09, X402-10, X402-11
Result: nothing could be graded: 0 graded, 1 no verdict (exit 2).
```

The message was clear about the cause and the fix.

**The faucet refused.** faucet.circle.com answered: "limit exceeded. Sorry, you've hit the limit. We'll have more test
tokens available in 2 hours."

**Workaround.** The payer had about 20,000 test XLM, so I swapped about 0.46 XLM for 1 USDC on the Stellar testnet DEX
with a path payment from the payer to itself, signed in my own shell. The faucet's USDC arrived later as well.

**Wrong folder.** My next run was from my home folder, not the starter:

```
node.exe : Invalid wasit.config.json:
  - (file): cannot read wasit.config.json (ENOENT)
```

The README's "When something fails" table names this one.

**The run that passed**, from the starter folder:

```powershell
cd "C:\Users\Adam Yazid\wasit-starter"
$env:STELLAR_PRIVATE_KEY = [System.Net.NetworkCredential]::new('', (Read-Host 'Payer secret' -AsSecureString)).Password
npx -y @wasit-dev/cli@0.8.0 run --start 2>&1 | Tee-Object testnet-run.txt
Remove-Item Env:STELLAR_PRIVATE_KEY
```

```
node.exe : [service]
    + CategoryInfo          : NotSpecified: ([service] :String) [], RemoteException
    + FullyQualifiedErrorId : NativeCommandError
...
Payment tier on stellar:testnet (test network): test funds. Payer GAR65TAK...; at most $1.00 per payment; this run could spend up to $0.045 of the $5.00 cap.
X402-11: the payment was sent with the request the service must refuse (HTTP 400); reading the chain once a ledger until its authorization expires at ledger 6364631, for at most 360 s.

paid  x402  POST /paid: conformant
  PASS  X402-01  402 Response Status
  PASS  X402-02  Payment Header Present
  PASS  X402-03  Header Payload Decodable
  PASS  X402-04  Required Fields Present
  PASS  X402-05  Network Identifier Valid
  PASS  X402-06  Signature Resubmit Accepted
        ... settled on-chain for exactly the advertised 100000 base units ... (tx e599bb47..., linked below).
  PASS  X402-07  Invalid Signature Rejected
  PASS  X402-08  Payment Replay Rejected
  PASS  X402-09  Underpayment Rejected
  PASS  X402-10  Expired Authorization Rejected
  PASS  X402-11  Rejected Request Not Settled
        The request the config declares invalid was refused (HTTP 400: text is required (a string of 1 to 10000 characters)), and the payment was not taken ...

Summary: 1 graded.
Result: 1 graded (exit 0).
```

About two minutes, as the README says (X402-11 waits for the authorization to expire). The settled payment:
[e599bb47...](https://stellar.expert/explorer/testnet/tx/e599bb47be41f107f1a60ed4372cc284f4e3205fbde3dd2fa30462a028df4926).

Two things I noticed in PowerShell 5.1:

- `2>&1` wraps the first stderr line as `node.exe : [service]` with a red `NativeCommandError` block. The run carries
  on; it only looks like a failure.
- `Tee-Object` writes `testnet-run.txt` as UTF-16 LE. Notepad shows it fine, but `grep` and other tools see a binary
  file. I opened it in Notepad to copy it into my report.

## 6. CI

| Run | Result |
| --- | --- |
| [First push to main](https://github.com/MazySoHee/wasit-mini-agent/actions/runs/50775841555) | Red: the config still had the template's placeholder address. The README warns about this. |
| [Pull request #1](https://github.com/MazySoHee/wasit-mini-agent/pull/1) ([run](https://github.com/MazySoHee/wasit-mini-agent/actions/runs/50776247809)) | Green. Check "Wasit conformance" and the comment "Wasit: ✅ conformant", X402-01 to 05 (read-only tier on a pull request). |
| [Push to main after the merge](https://github.com/MazySoHee/wasit-mini-agent/actions/runs/50776500484) | Green. "Wasit (mainnet, read-only)" shows green but ran nothing: its notice asks for `OZ_MAINNET_API_KEY`. |
| [By hand, `testnet-full`](https://github.com/MazySoHee/wasit-mini-agent/actions/runs/50779067641) | Green. With the secret `WASIT_TESTNET_PAYER`: X402-01 to 11 pass in 2 min 51 s. |

GitHub also warned that `actions/checkout`, `actions/setup-node` and `actions/upload-artifact` target the deprecated
Node.js 20.

## What I would tell the next Windows user

1. Expect the npm warnings and the red `NativeCommandError`; read down to the `Result` line.
2. `cd` into the starter folder before every `wasit run`.
3. Ask the faucet for USDC early. If it is rate limited, a small XLM to USDC swap on the testnet DEX works.
4. Open the `Tee-Object` files in Notepad before you paste them.

## 7. Second day: the mainnet checks, and Anchor Finder (2026-12-22)

### Timeline (UTC)

| Time | Step | Result |
| --- | --- | --- |
| 12:13 | Push to main (docs only), payment tier in CI | **X402-06 fail**: `fee_exceeds_maximum`; a rerun failed the same way |
| before 12:34 | `npm start` on mainnet with my OpenZeppelin key | stopped: **401** from the mainnet facilitator |
| 12:34 | Text tool, `wasit run --read-only --env mainnet` with the right key | X402-01 to 05 pass |
| 12:35 | CI by hand, `mainnet-read-only` | **fail**: the secret still held the wrong key |
| 12:38 | CI again, after I replaced the secret | X402-01 to 05 pass |
| 13:02 | Anchor Finder: pull request #5 | CI green, "conformant" |
| 13:04 | Merge, payment tier in CI | **X402-06 fail** again: `fee_exceeds_maximum`; mainnet read-only passes |
| 13:14 | Anchor Finder, `wasit run --start` with an OpenZeppelin **testnet** key | **X402-01 to 11 pass** |
| 13:25 | Anchor Finder, `wasit run --read-only --env mainnet` | X402-01 to 05 pass |
| 13:28 | Workflow change tried from a branch | refused: Wasit pays on the default branch only |
| 13:31 | Merge of the workflow change, payment tier in CI | **X402-01 to 11 pass** through OpenZeppelin |

### The key that was not the mainnet key

```
seller: the facilitator https://channels.openzeppelin.com/x402 did not answer /supported (Facilitator getSupported
failed (401): {"success":false,"code":401,"error":"Unauthorized","message":"Unauthorized"}). Is OZ_API_KEY the key for
this network? A testnet key does not work on mainnet, and the reverse.
```

The seller stopped before listening, and the message named the likely cause. I took a key from
`channels.openzeppelin.com/gen` (GitHub login) and the seller started:
`seller ready on http://127.0.0.1:4414/paid (POST, $0.01, stellar:pubnet, ...)`. I had already saved the wrong key as
the secret `OZ_MAINNET_API_KEY`, so the first [`mainnet-read-only` run](https://github.com/MazySoHee/wasit-mini-agent/actions/runs/51058856568)
failed with the same 401; after `gh secret set OZ_MAINNET_API_KEY` with the right key,
[it passed](https://github.com/MazySoHee/wasit-mini-agent/actions/runs/51059565781).

### Anchor Finder

I replaced the text tool with the service I want to keep building: from an anchor's home domain or one of its assets,
it reads the anchor's `stellar.toml` and its SEP-6 and SEP-24 `/info`, and answers what the anchor offers. In
`wasit.config.json` the valid request is `{ "domain": "testanchor.stellar.org" }` and the refused one
`{ "note": "no domain here" }`. The offline tests (38) run against a stand-in anchor, and
`wasit run --read-only --start` passed X402-01 to 05 before I opened [pull request #5](https://github.com/MazySoHee/wasit-mini-agent/pull/5).

### Testnet fees, and the facilitator that refused

On the push to main the payment tier failed at X402-06:

```
"status": "FAIL",
"detail": "Expected 2xx after a valid payment, got 402 (invalid_exact_stellar_payload_fee_exceeds_maximum)."
Result: 1 endpoint is non-conformant (1 graded (1 non-conformant)) (exit 1).
```

Nothing in the seller had changed; Horizon's `fee_stats` showed a p90 of about 100,000,000 to 200,000,000 stroops, and
the public x402.org facilitator refused to pay that fee. From my terminal I gave the seller an OpenZeppelin **testnet**
key (`channels.openzeppelin.com/testnet/gen`, no login) next to the payer key:

```powershell
$env:OZ_API_KEY = [System.Net.NetworkCredential]::new('', (Read-Host 'OZ testnet key' -AsSecureString)).Password
$env:STELLAR_PRIVATE_KEY = [System.Net.NetworkCredential]::new('', (Read-Host 'Payer secret' -AsSecureString)).Password
npx -y @wasit-dev/cli@0.8.0 run --start 2>&1 | Tee-Object testnet-run.txt
Remove-Item Env:STELLAR_PRIVATE_KEY, Env:OZ_API_KEY
```

```
[service] seller: facilitator OpenZeppelin (Built on Stellar), https://channels.openzeppelin.com/x402/testnet: stellar:testnet exact, x402 v2, fees sponsored: yes
paid  x402  POST /paid: conformant
  PASS  X402-01 ... X402-11
  PASS  X402-11  Rejected Request Not Settled
        The request the config declares invalid was refused (HTTP 400: send one of "domain" (for example
        "testanchor.stellar.org") or "asset" ("CODE:ISSUER")), and the payment was not taken ...
Result: 1 graded (exit 0).
```

The settled payment of X402-06:
[536ba499...](https://stellar.expert/explorer/testnet/tx/536ba499d127dc1661110f6c9c1a99162d3b1736fe07dc78b54d67d2836bcec8).

### Moving that fix into CI

The starter's workflow runs the testnet job on the public facilitator. I added one secret, `OZ_TESTNET_API_KEY`, and
gave it to the seller as `OZ_API_KEY` in the testnet job, gated like the payer key (never on a pull request, never in
the mainnet jobs); the starter's safety test checks that gate and that list of secrets. I tried it from the branch
first, and Wasit refused, as it should:

```
wasit run: STELLAR_PRIVATE_KEY is set, and this run may not pay (workflow_dispatch on refs/heads/ci-oz-testnet, not the
default branch main ...). Nothing was started or sent
```

So the change could only be proved after the merge: on [run 51070250725](https://github.com/MazySoHee/wasit-mini-agent/actions/runs/51070250725)
the seller used OpenZeppelin's facilitator and X402-01 to 11 passed, while testnet fees were still high; the mainnet
read-only job passed in the same run.

### What I would add for the next user

5. If X402-06 fails with `fee_exceeds_maximum`, look at testnet fees before you look at your code; an OpenZeppelin
   testnet key (no login) gets the run through.
6. Keep the mainnet and testnet OpenZeppelin keys apart from the start, and check the mainnet one with `npm start`
   before you save it as a secret.
