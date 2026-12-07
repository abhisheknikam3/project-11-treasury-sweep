# Project 11: Open Banking PSD2 Multi-Bank Treasury & Liquidity Sweeper (Treasury-Sweep)

**Document Code:** `N8N-API-BANK-PRJ-11`  
**Standard:** Enterprise Production Architecture Specification  
**Author / Lead Integration Engineer:** Abhishek Nikam (`abhishek.n@tayanasolutions.com`)  
**Repository:** `https://github.com/abhisheknikam3/project-11-treasury-sweep`  
**Primary Workflow File:** `Treasury_Sweep_Production_Workflow.json`  

---

## 1. Executive Charter & System Overview

Multinational corporate treasuries hold working capital fragmented across regional commercial bank accounts in `EUR`, `GBP`, and `USD`. The **Treasury-Sweep** platform automates intraday cash sweeping and overnight money-market yield optimization through:
- **Open Banking PSD2 Cash-Event Intake**: `POST /v1/treasury/cash-event` with constant-time HMAC-SHA256 verification (`crypto.timingSafeEqual` + pure-JS fallback), $\pm 300\text{s}$ bi-directional replay window, and SHA-256 idempotency deduplication.
- **Upstream GraphQL Treasury Hub**: `POST /graphql` retrieving target peg balance, FX rate to USD, source/target basis-point yields, wire fees, and stale consent IDs.
- **Binary Nostro CAMT.053 PDF Reconciliation**: Native n8n `Extract from File (PDF)` parsing `nostro_bank_statement.pdf` and strictly enforcing `Opening + Credits - Debits === Closing`.
- **Dual Counterparty & Yield-Spread Compute Engine**: BigInt ISO 13616 IBAN Modulo-97 validation, ISO 9362 SWIFT/BIC validation, ACT/360 overnight net-yield math in integer cents, and `+E.164` / RFC 5322 contact hygiene.
- **Mandatory Corporate Treasurer Dual-Control HITL Gate**: Webhook-resumable `Wait` node gating inter-bank sweeps exceeding `\$250,000` (`fx_converted_usd_cents > 25000000`) with positive net yield.
- **FAPI OAuth2 Mutex & Multi-Method PSD2 REST CRUD**: 60-second safety buffer + spin-lock token management driving `POST /v1/pis/domestic-payments` (with `x-idempotency-key`), `PUT /v1/treasury/sweep-rules/:sourceIban`, `PATCH /v1/consents/:activeConsentId/limits`, and `DELETE /v1/consents/:staleConsentId`.
- **RFC 5988 AIS Ledger Pagination & Fault Tolerance**: Base64 cursor decoding with adaptive rate-limit pacing, HTTP 400 Poison Pill immediate DLQ quarantine, HTTP 429 jittered exponential backoff, HTTP 503 hot failover to secondary bank rail, PostgreSQL audit persistence, and `#corporate-treasury` Slack alerting.

---

## 2. End-to-End System Architecture

```
[ PSD2 Cash Event Webhook ] -> [ Phase 1-2 HMAC / Replay / Dedupe ] -> [ Respond 202 / 401 / 403 ]
                                              │
                                       (Proceed = True)
                                              │
                 ┌────────────────────────────┼────────────────────────────┐
                 ▼                            ▼                            ▼
    [ GraphQL FX & Yield ]           [ Nostro PDF Extract ]       [ Webhook Context ]
                 └────────────────────────────┼────────────────────────────┘
                                              ▼
                              [ 3-Stream Composite Key Merge ]
                                              │
                                              ▼
                       [ Phase 5: IBAN Mod-97, SWIFT/BIC & Yield Math ]
                                              │
                        ┌─────────────────────┴─────────────────────┐
               (Recon/Routing Fail)                           (Valid & Positive Yield)
                        │                                           │
                        ▼                                           ▼
               [ PG DLQ Recon ]                       [ Wait Corporate Treasurer HITL ]
                                                                    │
                                                            (decision = APPROVED)
                                                                    │
                                                                    ▼
                                                    [ FAPI OAuth2 Mutex Spin-Lock ]
                                                                    │
                                                                    ▼
                                              [ PSD2 REST CRUD Loop (POST/PUT/PATCH/DELETE) ]
                                                ├─ 400 -> POISON_PILL_400 -> PG DLQ REST
                                                ├─ 429 -> Jittered Exponential Wait
                                                └─ 503 -> Hot Failover to Secondary Rail
                                                                    │
                                                                    ▼
                                              [ RFC 5988 AIS Paginated Ledger Harvester ]
                                                                    │
                                                                    ▼
                                              [ PG Upsert Sweep + Slack #corporate-treasury ]
```

---

## 3. Core Financial & Cryptographic Engineering

### 3.1 Overnight Yield-Spread Optimizer (Integer Cents, ACT/360)
$$\text{ExcessCash} = \max(0, \text{ClosingBalance} - \text{TargetPeg})$$
$$\text{GrossOvernightInterest} = \operatorname{round}\left(\text{ExcessCash} \times \frac{\text{TargetBps} - \text{SourceBps}}{10000 \times 360}\right), \quad \text{NetYield} = \text{GrossOvernightInterest} - \text{WireFee}$$

For the reference Nostro statement (`Closing = 190,000,000 cents`, `TargetPeg = 50,000,000 cents`):
- $\text{ExcessCash} = 140,000,000\text{ cents}$ (`€1,400,000`)
- $\text{Spread} = 385 - 25 = 360\text{ bps}$
- $\text{GrossOvernightInterest} = \operatorname{round}(140,000,000 \times 360 / 3,600,000) = 14,000\text{ cents}$ (`€140.00`)
- $\text{NetYield} = 14,000 - 1,500 = 12,500\text{ cents}$ (`€125.00/night`)

### 3.2 Dual Counterparty Validation
- **ISO 13616 IBAN Modulo-97 (`BigInt`)**: Rearranges the first 4 characters to the end, maps `A–Z` to `10–35`, and verifies `BigInt(numeric) % 97n === 1n`.
- **ISO 9362 SWIFT/BIC**: Validates `^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$`.

---

## 4. Test Execution Matrix (TC-01 through TC-07)

| Test ID | Scenario Name | Input Conditions | Expected Workflow Behavior |
| :---: | :--- | :--- | :--- |
| **TC-01** | **Happy Path Overnight Cash Sweep** | Valid HMAC, valid IBAN/BIC, Closing `1.9M` vs Peg `500k`, Treasurer approves. | Net yield `+12,500 cents`; HITL approved; `POST/PUT/PATCH/DELETE` succeed; Postgres updated. |
| **TC-02** | **HMAC Forgery Rejection** | Corrupted `x-psd2-signature-sha256`. | Constant-time check rejects with `HTTP 401`; immediate abort. |
| **TC-03** | **Replay Window Violation** | Timestamp 11 minutes stale (`now - 660,000ms`). | Rejected with `HTTP 403 REPLAY_WINDOW_VIOLATION`. |
| **TC-04** | **Duplicate Sweep Prevention** | Identical `sweepId + sourceIban + valueDate` sent twice. | Dropped by `$getWorkflowStaticData('global').seenSweeps` mutex cache (`DUPLICATE_DROPPED`). |
| **TC-05** | **PDF Balance Reconciliation Break** | Statement Closing differs from `Opening + Credits - Debits`. | Caught in Phase 4/5; marked `RECON_FAILED` and quarantined to `treasury_dead_letter_queue`. |
| **TC-06** | **Primary Bank Rail 503 Failover** | Primary PSD2 PIS gateway returns `HTTP 503`. | Routes to Secondary Bank Rail; logs `failover_used = TRUE`. |
| **TC-07** | **PIS 400 Poison Pill Non-Retry** | Rejected beneficiary currency (`XXX`) returns `HTTP 400`. | Zero retries (`retry_attempts = 0`); quarantined as `POISON_PILL_400`. |

---

## 5. Running the Local Mock Server & Database

1. **PostgreSQL Setup**: Execute `schema.sql` to create `treasury_liquidity_sweeps`, `open_banking_api_telemetry`, and `treasury_dead_letter_queue`.
2. **Start Mock Open Banking Rails**:
   ```bash
   node mock-server/server.js
   ```
   - Primary Rail: `http://localhost:3001`
   - Secondary Backup Rail: `http://localhost:3002`
3. **Import & Activate**: Import `Treasury_Sweep_Production_Workflow.json` in n8n, attach your Postgres credential, and run `Postman_Collection_Treasury_Sweep.json` (TC-01 through TC-07).

---

## 6. Repository Artifacts Inventory

- `Treasury_Sweep_Production_Workflow.json`: Complete n8n workflow.
- `schema.sql`: PostgreSQL DDL schema and indices.
- `mock-server/server.js`: Dual-rail Open Banking GraphQL, FAPI OAuth2, PIS/AIS REST, and PDF mock server.
- `nostro_bank_statement.pdf` & `nostro_bank_statement.txt`: ISO 20022 CAMT.053 Nostro statement assets.
- `Postman_Collection_Treasury_Sweep.json`: Parameterized Postman test suite (TC-01 to TC-07 + HITL resume).
- `README.md` & `README.pdf`: Architecture specification.
