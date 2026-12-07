const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');

const PORT = process.env.PORT || 3001;
const SECONDARY_PORT = process.env.SECONDARY_PORT || 3002;

function createServer(isSecondary = false) {
  const seenIdempotencyKeys = new Set();

  return http.createServer((req, res) => {
    const parsedUrl = url.parse(req.url, true);
    const pathname = parsedUrl.pathname;
    let body = '';

    req.on('data', chunk => { body += chunk.toString(); });
    req.on('end', () => {
      let jsonBody = {};
      try { if (body) jsonBody = JSON.parse(body); } catch (e) {}

      // 1. Serve Binary Nostro Bank Statement PDF
      if (req.method === 'GET' && pathname === '/files/nostro_bank_statement.pdf') {
        const pdfPath = path.join(__dirname, '..', 'nostro_bank_statement.pdf');
        if (fs.existsSync(pdfPath)) {
          res.writeHead(200, { 'Content-Type': 'application/pdf' });
          return fs.createReadStream(pdfPath).pipe(res);
        }
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'PDF not found' }));
      }

      // 2. GraphQL Multi-Bank FX & Money-Market Yield Query
      if (req.method === 'POST' && pathname === '/graphql') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          data: {
            treasuryRates: {
              targetPegBalanceCents: 50000000,
              fxRateToUsd: 1.0850,
              sourceAccountYieldBps: 25,
              targetMmYieldBps: 385,
              wireFeeCents: 1500,
              staleConsentId: 'CONS-PSD2-OLD-1102'
            }
          }
        }));
      }

      // 3. FAPI OAuth2 Token Endpoint (5-minute expiry)
      if (req.method === 'POST' && pathname === '/oauth/token') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          access_token: 'fapi_psd2_tok_' + Date.now(),
          token_type: 'Bearer',
          expires_in: 300,
          scope: 'pis ais treasury'
        }));
      }

      // 4. POST /v1/pis/domestic-payments (with Poison Pill 400 & Failover 503 simulation)
      if (req.method === 'POST' && pathname === '/v1/pis/domestic-payments') {
        const idemKey = req.headers['x-idempotency-key'];
        if (jsonBody.currency === 'XXX' || jsonBody.simulatePis400) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'POISON_PILL_400', message: 'Rejected beneficiary currency' }));
        }
        if (!isSecondary && jsonBody.simulatePrimary503) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'SERVICE_UNAVAILABLE', message: 'Primary PSD2 PIS gateway offline' }));
        }
        if (idemKey && seenIdempotencyKeys.has(idemKey)) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ paymentId: 'PAY-IDEM-' + idemKey, status: 'SETTLED_IDEMPOTENT', rail: isSecondary ? 'SECONDARY' : 'PRIMARY' }));
        }
        if (idemKey) seenIdempotencyKeys.add(idemKey);
        res.writeHead(201, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ paymentId: 'PAY-SEPA-' + Date.now(), status: 'ACCP', rail: isSecondary ? 'SECONDARY' : 'PRIMARY' }));
      }

      // 5. PUT /v1/treasury/sweep-rules/:sourceIban
      if (req.method === 'PUT' && pathname.startsWith('/v1/treasury/sweep-rules/')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ status: 'RULE_UPSERTED', sourceIban: pathname.split('/').pop() }));
      }

      // 6. PATCH /v1/consents/:activeConsentId/limits
      if (req.method === 'PATCH' && pathname.startsWith('/v1/consents/') && pathname.endsWith('/limits')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ status: 'LIMITS_DECREMENTED', consentId: pathname.split('/')[3] }));
      }

      // 7. DELETE /v1/consents/:staleConsentId
      if (req.method === 'DELETE' && pathname.startsWith('/v1/consents/')) {
        res.writeHead(204);
        return res.end();
      }

      // 8. GET /v2/ais/accounts/:sourceIban/transactions (RFC 5988 Cursor Pagination)
      if (req.method === 'GET' && pathname.startsWith('/v2/ais/accounts/') && pathname.endsWith('/transactions')) {
        const cursor = parsedUrl.query.cursor;
        const base = `http://localhost:${isSecondary ? SECONDARY_PORT : PORT}`;
        if (!cursor) {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Link': `<${base}${pathname}?cursor=YWlzX3BhZ2VfMg==>; rel="next"`,
            'X-RateLimit-Remaining': '2',
            'X-RateLimit-Reset': String(Math.floor(Date.now() / 1000) + 5)
          });
          return res.end(JSON.stringify({
            transactions: [
              { txId: 'AIS-TX-101', amountCents: 85000000, type: 'CRDT' },
              { txId: 'AIS-TX-102', amountCents: 15000000, type: 'DBIT' }
            ]
          }));
        } else {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'X-RateLimit-Remaining': '1'
          });
          return res.end(JSON.stringify({
            transactions: [
              { txId: 'AIS-TX-103', amountCents: 190000000, type: 'CLBD', note: 'Final intraday Nostro settlement' }
            ]
          }));
        }
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not Found' }));
    });
  });
}

createServer(false).listen(PORT, () => console.log(`Primary Bank Rail Mock listening on http://localhost:${PORT}`));
createServer(true).listen(SECONDARY_PORT, () => console.log(`Secondary Bank Rail Mock listening on http://localhost:${SECONDARY_PORT}`));
