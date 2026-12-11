# Chess.com PubAPI rules and what the client does

Read on 2026-12-11 from
[the support article](https://support.chess.com/en/articles/9650547-what-is-the-pubapi-and-how-do-i-use-it)
(dated 2026-10-27) and [the published-data API page](https://www.chess.com/news/view/published-data-api)
(dated 2026-04-22). The two pages disagree on one point, noted below. Nothing here was confirmed with
Chess.com. Client: `backend/src/main/kotlin/com/chessprobe/service/ChessComClient.kt`.

| Rule (as published) | Status | What the client does |
|---|---|---|
| Send a recognisable User-Agent with contact information (recommended, so Chess.com can reach you before blocking) | Met | `ChessProbe/<version> (username: …; contact: …)`; see `desktop.md`. The shared desktop contact is a repository URL, not verified as sufficient |
| Serial access is unlimited; parallel or HTTP/2-multiplexed requests may get 429 | Met | One process-wide lock serialises every request, paced by `chess.pubapi.delay-ms` |
| 429 means too many requests; abnormal activity may be blocked | Met | 429 and 502–504 are retried with `Retry-After` or capped exponential backoff, then reported as unavailable for the existence check; the archive and game fetches rethrow the raw error. Neither page gives a retry schedule, so the backoff values are not verifiable against a rule |
| Use `ETag` / `Last-Modified` with `If-None-Match` / `If-Modified-Since`; a 304 means the copy is current | Not met | No conditional headers are sent; whole archives are re-fetched. No follow-up recorded yet; #88 (incremental archive handling) is the natural home |
| Responses refresh at most every 12 hours (support article) or 24 hours (API page) | Not verifiable | The pages conflict. Re-imports are not throttled by age; would belong with conditional requests |
| Send `Accept-Encoding: gzip` | Not met | The JDK `HttpURLConnection` behind the client sends no `Accept-Encoding` (the header capture in `desktop.md` shows only User-Agent, Accept and Connection). No follow-up recorded yet |
| 301: use the new URL; 410: never request that URL again | Not met for 410; 301 not verified | A 410 is rethrown like any non-transient error (`executeWithRetry`) and nothing remembers it, so the URL is requested again next time. How a 301 is handled was not tested. Low impact for URLs the API itself lists |
| Respect Chess.com's intellectual property; state that the product is not affiliated | Not verifiable here | The non-affiliation statement is tracked as #977 |
| Read-only, public data only, no undocumented endpoints | Met | Only documented public endpoints are called |
