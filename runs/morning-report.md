# GhostFlag morning report

Built only from GhostFlag's SQLite database, which was last written at 2026-12-23T14:43:44.396Z.

## Summary

| Status | Flags |
| --- | --- |
| BLOCKED | 1 |
| MERGED | 8 |
| REFUSED | 6 |

Source: flags.status.

## Shipped and verified pull requests

| Flag | Status | PR | Head SHA | AST complexity | Sonar cognitive complexity | Lines of code | Quality gate | New issues |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| FLAG_01_NEW_CHECKOUT | MERGED | #1 | bdae91c251b59704804f2effe445f322011485b7 | 15 → 11 (-4) | 21 → 8 (-13) | 195 → 150 (-45) | OK | 0 |
| FLAG_02_TIERED_PRICING | MERGED | #2 | e9bea81eb2c824e6ad4200c5f9e1c984e508b0ed | 12 → 8 (-4) | 16 → 7 (-9) | 107 → 75 (-32) | OK | 0 |
| FLAG_03_ZONE_SHIPPING | MERGED | #3 | 4e8e430a282a7b50df24fba3d7b171754277b309 | 10 → 7 (-3) | 19 → 7 (-12) | 97 → 68 (-29) | OK | 0 |
| FLAG_04_SMART_RECOMMENDATIONS | MERGED | #4 | 3433672984df6fdccacd0dd3abfc09a76c0fa957 | 9 → 6 (-3) | 17 → 7 (-10) | 54 → 34 (-20) | OK | 0 |
| FLAG_06_ABANDONED_PROMO_BANNER | MERGED | #5 | d6efd1de8196ae5ce46cb6780d6e833ab9622258 | 8 → 6 (-2) | 11 → 4 (-7) | 67 → 45 (-22) | OK | 0 |
| FLAG_13_GIFT_WRAP | MERGED | #6 | cdc9463fb6e10c1aba9ec08e2e8ce6b0b22cbb22 | 8 → 5 (-3) | 8 → 3 (-5) | 52 → 29 (-23) | OK | 0 |
| FLAG_14_LOYALTY_PERKS | MERGED | #7 | 6c645f1f9a26fcd2235b37b8adbf13e8fbae7930 | 7 → 5 (-2) | 5 → 2 (-3) | 43 → 29 (-14) | OK | 0 |
| FLAG_15_ORDER_NOTES | MERGED | #8 | 475fa5ced684aa98ba7e3e71eda910a1c64d9650 | 7 → 5 (-2) | 6 → 3 (-3) | 47 → 27 (-20) | OK | 0 |

Source: flags.prNumber, flags.headSha and flags.metricsJson. Sonar compares only the files each pull request changed.

## Crash and stale-lock recovery

| Time (UTC) | Flag | Event | Details |
| --- | --- | --- | --- |
| 2026-12-23T14:43:29.540Z | - | LOCK_RECOVERED | stale lock recovered (dead PID 3136) |
| 2026-12-23T14:43:29.825Z | FLAG_15_ORDER_NOTES | RESUMED | from the Omega checkpoint of 2026-12-23T14:42:43.000Z at gatekeeper; completed steps skipped: reconciler, surgeon |

Source: events.

## Runs

| Run | PID | Started (UTC) | Ended (UTC) | Status | Note |
| --- | --- | --- | --- | --- | --- |
| 1 | 24960 | 2026-12-22T20:06:19.335Z | 2026-12-23T07:12:51.879Z | FINISHED | - |
| 2 | 11324 | 2026-12-23T07:30:33.807Z | 2026-12-23T14:00:33.936Z | FINISHED | - |
| 3 | 3136 | 2026-12-23T14:41:31.129Z | 2026-12-23T14:43:29.539Z | CRASHED | stale lock recovered (dead PID 3136) |
| 4 | 37412 | 2026-12-23T14:43:29.547Z | 2026-12-23T14:43:44.687Z | FINISHED | - |

Source: runs.

## Refused by the 5-rule safety policy

| Flag | Rules broken |
| --- | --- |
| FLAG_05_INVENTORY_RESERVATIONS | R5: non-JS references at config/alerts.yml:12 |
| FLAG_08_PAYMENT_KILL_SWITCH | R1: type must be "release", found "kill-switch" |
| FLAG_09_STAGING_MISMATCH | R2: dev, staging and prod rollouts must all be 100 or all be 0, found dev=100, staging=0, prod=100 |
| FLAG_10_FRESH_SEARCH_RANKER | R3: daysSinceLastChange must be at least 30, found 4 |
| FLAG_11_BETA_OVERRIDE_PRICING | R4: overrides must be an empty array, found ["beta-testers","enterprise-acct-42"] |
| FLAG_12_DYNAMIC_THEME | R5: dynamic references at src/services/theme.js:3, src/services/theme.js:10 |

Source: flags.reason.

## Blocked by the gatekeeper or a surviving test

| Flag | PR | Retries used | Reason |
| --- | --- | --- | --- |
| FLAG_07_LEGACY_INVOICE_TOTAL | none opened | 0 | SURVIVING_TEST_FAILURE: tests/invoice-compat.test.js fails without the flag |

Source: flags.reason, flags.prNumber and flags.retryCount.

## What happened to the blocked flags

| Time (UTC) | Flag | Event | Details |
| --- | --- | --- | --- |
| 2026-12-22T20:06:20.926Z | FLAG_07_LEGACY_INVOICE_TOTAL | QUEUED | approved for cleanup |
| 2026-12-22T20:14:46.004Z | FLAG_07_LEGACY_INVOICE_TOTAL | STEP_STARTED | reconciler |
| 2026-12-22T20:14:48.651Z | FLAG_07_LEGACY_INVOICE_TOTAL | RECONCILE | detected NOT_STARTED |
| 2026-12-22T20:14:48.659Z | FLAG_07_LEGACY_INVOICE_TOTAL | STEP_FINISHED | reconciler, next TIRION_SURGERY |
| 2026-12-22T20:14:48.666Z | FLAG_07_LEGACY_INVOICE_TOTAL | STEP_STARTED | surgeon |
| 2026-12-22T20:14:49.922Z | FLAG_07_LEGACY_INVOICE_TOTAL | TIRION_STARTED | on ghostflag/FLAG_07_LEGACY_INVOICE_TOTAL |
| 2026-12-22T20:15:28.150Z | FLAG_07_LEGACY_INVOICE_TOTAL | TIRION_FINISHED | Tirion failed with exit code 1: warning: stopped early because the model did not produce a usable result after retrying. Completion recovery stopped: the check still fails after one request, with no file changed since. The check `shell: npx --no-install vitest run --pool=threads` still fails, continue it in the session with `tirion --resume sess_6db34895fd43da4a` |
| 2026-12-22T20:15:28.547Z | FLAG_07_LEGACY_INVOICE_TOTAL | DIFF_SCOPE_PASSED | every change is inside the Flag Manifest and no reference is left |
| 2026-12-22T20:15:30.328Z | FLAG_07_LEGACY_INVOICE_TOTAL | BLOCKED | SURVIVING_TEST_FAILURE: tests/invoice-compat.test.js fails without the flag |
| 2026-12-22T20:15:30.331Z | FLAG_07_LEGACY_INVOICE_TOTAL | STEP_FINISHED | surgeon, next SKIP |

Source: events.

## Errors

None.

Source: events.
