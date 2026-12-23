# CX (Cathay / Asia Miles) Test Fixtures

These fixtures are **synthetic, allowlisted** test payloads modeled after Cathay's Amadeus AwardV3 `availability` response schema for offline `CXParser` verification (`Milestone 6A`).

- **Live connectivity status:** Unverified (deferred to `Milestone 6B`).
- **Sanitization:** Strictly contains allowlisted schedule, dictionary, and cabin-status fields only—no cookies, auth headers, session tokens, member IDs, or passenger PII.
- **Verification:** Scanned by `npm run check:fixtures` in CI.
