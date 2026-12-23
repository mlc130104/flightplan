# NH (ANA Mileage Club) Test Fixtures

These fixtures are **synthetic, allowlisted** test payloads for offline `NHParser` verification (`Milestone 5A`).

- **Live connectivity status:** Unverified (deferred to `Milestone 5B`; initial live recon encountered ANA `/en/us/error/` redirects).
- **Sanitization:** Contains only allowlisted schedule, cabin, and availability fields—no cookies, auth headers, Akamai tokens, AMC member numbers, or passenger PII.
- **Verification:** Scanned by `npm run check:fixtures` in CI.
