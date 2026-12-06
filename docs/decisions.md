# Design decisions

Why SlashSplit is built the way it is, and what each choice costs. One entry per decision: the choice, the reason, the trade-off, and where it lives in the code.

## 1. Money is integer cents, split by largest remainder

- **Choice:** every amount is an integer number of cents. A total is split by giving each share its floor, then handing the leftover cents one at a time to the largest remainders; a tie goes to the member who joined first.
- **Why:** float sums drift (0.1 + 0.2 ≠ 0.3), and a split has to add back to the receipt total to the cent. Every split function asserts that it does.
- **Trade-off:** one member can pay a cent more than another on the same bill. The extra cent always goes to the same person on a tie, which is deterministic but not "fair" over many bills.
- **Code:** `src/lib/split/allocate.ts` (`allocateByWeight`, `assertSumsTo`); member order from `listMembers` (joinedAt, then userId).

## 2. Tax follows the items that carry it

- **Choice:** each tax line (GST, PST) is split across the items tagged with it, in proportion to their price, with the same largest-remainder rounding.
- **Why:** on a real receipt only some lines are taxed; splitting tax evenly would charge the person who bought only milk for someone else's chips.
- **Trade-off:** the receipt must say which lines are taxed. Negative lines (discounts) carry no tax.
- **Code:** `allocateTax` in `src/lib/split/allocate.ts`; PLAN §5.2.

## 3. The AI's receipt reading is untrusted: it becomes a draft

- **Choice:** Gemini's reply must pass a zod schema and is saved as a `DRAFT`. A draft counts toward nobody's balance until a roommate confirms it, and confirm is refused unless items plus taxes equal the total.
- **Why:** an LLM can misread a price or invent a line. A human review step plus an arithmetic check catches it before money moves.
- **Trade-off:** one extra click per scanned receipt, and a draft that doesn't add up must be fixed by hand.
- **Code:** `src/server/receipts.ts`, `confirmExpense` in `src/server/expenses.ts`.

## 4. Receipt scans are capped per user per day

- **Choice:** each user gets `RECEIPT_SCAN_DAILY_LIMIT` scans per UTC day (default 20); past that the route returns 429 with `Retry-After`. The count is one row per user and day, bumped by a single `INSERT … ON CONFLICT DO UPDATE … WHERE count < limit`.
- **Why:** each scan is a paid Gemini call, and without a cap any signed-in user could spend the whole API budget. One SQL statement keeps concurrent scans from slipping past the limit.
- **Trade-off:** the window is the UTC day, so it resets in the afternoon in Vancouver, not at local midnight. A refused upload (wrong type, too large) doesn't count; a scan Gemini fails on does, because it still cost a call.
- **Code:** `src/server/receipt-quota.ts`, `src/lib/receipt/quota.ts`, the scan route.

## 5. Photos are compressed in the browser

- **Choice:** a photo over the upload budget is shrunk and re-encoded as JPEG in the browser before upload.
- **Why:** Vercel rejects request bodies above about 4.5 MB before the route runs, and phone photos are often larger.
- **Trade-off:** compression costs a moment on the phone; text stays legible at a 1280 px long edge.
- **Code:** `src/lib/receipt/compress.ts`.

## 6. Sign-in is Google; API tokens are stored only as hashes

- **Choice:** users sign in with Google through Better Auth; the session is a signed JWT cookie backed by a `Session` row. Scripts use a personal Bearer token, of which only the SHA-256 hash is stored.
- **Why:** no passwords to store. A leaked database row doesn't reveal a usable token.
- **Trade-off:** a lost token can't be shown again; the user creates a new one.
- **Code:** `src/server/auth.ts`, `src/server/tokens.ts`.

### Addendum: token management checks the database session

- **Choice:** creating, listing and revoking tokens (the three `/api/v1/tokens` operations, the tokens page and its server actions) call `getSession` with `disableCookieCache`, so they read the `Session` row and refuse a cookie whose row is gone or expired: 401 on the routes, a redirect to sign-in from the page and the actions.
- **Why:** the cookie cache keeps a signed copy of the session in the cookie, and Better Auth trusts a valid signature without asking the database. Sign-out expires the cookies in that browser, but a copy taken earlier (stolen or logged) still carries a valid signature, and so does the cookie of a session whose row was deleted another way (revoked) or has expired. For up to 5 minutes such a cookie could still create a Bearer token, which turned a short-lived cookie into a credential that never expires.
- **Trade-off:** each token call reads the `Session` row, re-signs the `session_data` cookie and sends it back as Set-Cookie, and about once a day (`updateAge`) also writes a session refresh to the row. Other cookie calls (household pages, the 2 s `/version` poll) keep the cache and its window of up to 5 minutes, in exchange for no database hit per request. Minting credentials can't accept that window.
- **Code:** `databaseSessionUserId` in `src/server/api.ts`, used by `requireSession`, `src/app/settings/tokens/page.tsx` and `src/app/settings/tokens/actions.ts`.

## 7. Real-time runs on polling in production

- **Choice:** the household page polls `/version` every 2 s; Pusher push is wired but optional, and production runs without it.
- **Why:** no extra service or account to run for a household-sized app; a version number makes each poll cheap.
- **Trade-off:** up to 2 s of delay, and a request every 2 s per open page.
- **Code:** `src/server/realtime.ts`, the household page.

## 8. Every pull request is tested on its own preview

- **Choice:** each PR gets a Vercel preview on its own Neon database branch, and Playwright runs against that preview in CI. Rate limiting is off only where the test login is on.
- **Why:** some failures only show on a real deployment. The sign-in rate limit failed 19 of 34 end-to-end tests on previews, which local runs never showed.
- **Trade-off:** a slower PR loop, and the free Neon plan caps preview branches, so a cleanup job deletes stale ones.
- **Code:** `.github/workflows/e2e-preview.yml`, `neon-preview-cleanup.yml`, `scripts/vercel-build.mjs`.

## 9. Settling up is greedy

- **Choice:** the member who owes the most pays the member owed the most, repeated until everyone is even.
- **Why:** simple, and n members need at most n − 1 transfers.
- **Trade-off:** it is not guaranteed to find the fewest transfers; that problem is NP-hard in general.
- **Code:** `planSettlement` in `src/lib/split/balances.ts`.

## 10. Editing an expense locks its row first

- **Choice:** an edit starts with a guarded UPDATE of the expense row, which locks it. A second save of the same expense waits, then replaces the first save's rows. An expense deleted meanwhile matches nothing, so the edit answers 404.
- **Why:** when two roommates saved one expense at once, both saves deleted the old shares and inserted new ones, leaving double shares, and the household's balances returned 500. Under Postgres READ COMMITTED a statement sees only rows committed before it started, so the second DELETE missed the first save's new rows.
- **Trade-off:** the last writer wins, and a simultaneous edit is overwritten without a warning. A version column with 409 would catch that, at the cost of a migration and an API change. A waiting edit also holds a pool connection, and the wait counts against Prisma's 5 s transaction timeout; past it the edit returns 500 and rolls back, leaving the old shares intact.
- **Code:** `updateExpense` in `src/server/expenses.ts`; `tests/integration/expense-concurrency.test.ts`.

## 11. Amounts are capped at $100,000 and weights at 10,000

- **Choice:** one zod helper, `boundedCents`, caps every amount at 10,000,000 cents ($100,000). Totals, taxes and settlements run from 0 to the cap; only item prices take either sign, so a discount line can go down to −$100,000. The same bounds apply to Gemini's reply. Split weights are capped at 10,000. After an itemized split, the server also rejects any one share past ±$100,000.
- **Why:** Postgres stores cents as 32-bit integers, but zod only checked "integer", so an oversized total or settlement crashed with a 500, and an oversized Gemini reply crashed after the scan quota was charged. Now such a reply becomes an empty draft with `scanError`, like any reply that fails validation. The cap sits below the column limit and keeps `total × weight` and `tax × price` under 2⁵³, so the split math stays exact. Bounding inputs alone wasn't enough: a discount-heavy itemized bill can still push one person's share past int4.
- **Trade-off:** a real bill over $100,000 cannot be recorded, and any stored row above the cap can no longer be edited. Raising the cap means changing `MAX_CENTS`, which every limit and its error message reads, but the cap must stay below about 9.4×10⁷ cents for the math to stay exact. Widening the columns to `BigInt` would remove the limit at the cost of a migration and a JSON serializer, and JS would still need the 2⁵³ bound.
- **Code:** `MAX_CENTS`, `MAX_WEIGHT` and `boundedCents` in `src/lib/schemas/expenses.ts`; the share check in `computeSharesForInput` in `src/server/expenses.ts`; `tests/unit/amount-bounds.test.ts`, and the limit tests in `tests/integration/expenses.test.ts`, `draft-confirm.test.ts`, `balances.test.ts` and `receipts.test.ts`. The OpenAPI spec shows the limits because it is generated from the same schemas.
