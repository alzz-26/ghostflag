# GhostFlag

An overnight crew that removes stale feature flags from a JavaScript or TypeScript repository. It cleans up only flags it can prove are safe, and it picks up where it stopped after a crash.

## Status

Built so far: the single-instance lock, the Flag Archaeologist, the Safety & Policy Classifier, the SQLite store and the startup reconciler. None of these use a language model.

Not built yet: the Omega workflow and nightly schedule, the Tirion surgery worker, the SonarQube gate, and a command to start it all. The modules are used only by the tests for now.

## Setup

Needs Node.js 22.18 or newer and Git.

```
npm install
npm test
```

Copy `.env.example` to `.env` and fill it in before connecting a real repository.

## flags.json

The target repository keeps its flags in `flags.json` at its root, as an array or as `{ "flags": [...] }`:

```json
[
  {
    "id": "new-checkout",
    "type": "release",
    "rollouts": { "dev": 100, "staging": 100, "prod": 100 },
    "daysSinceLastChange": 45,
    "targetingRules": [],
    "overrides": []
  }
]
```

The percentages can also be under `environments` instead of `rollouts`. If a flag has both, `environments` is used.

## When a flag is approved

All five rules must pass. A missing or unexpected value is a refusal, and the Refusal Ledger names every rule that failed.

| Rule | Requirement |
| --- | --- |
| R1 | `type` is `"release"` |
| R2 | `dev`, `staging` and `prod` rollouts are all `100` or all `0` |
| R3 | `daysSinceLastChange` is at least 30 |
| R4 | `targetingRules` and `overrides` are both present and empty |
| R5 | Every code reference is static, there is at least one, and no config file mentions the flag |

A reference is **static** when the exact id is written where the flag is looked up or declared, such as `isEnabled('new-checkout')`. It is **dynamic** when the id is assembled, stored in a variable or list, or read through an alias.

A lookup whose key cannot be known, such as `isEnabled(name)`, could mean any flag, so it blocks **every** flag. There are two exceptions:

- A wrapper that passes on its own parameter blocks nothing, because its callers are checked instead.
- A key read from a `Map`, object or array written out in the same file, such as `isEnabled(THEMES.get(name))`, blocks only the flags in that collection. This applies only while every value is a constant and the file never changes, exports or passes on the collection.

Set `FLAG_ACCESSORS` to the names your code reads flags through.

Config files are `.yml`, `.yaml`, `.json`, `.env.example` and everything in `.github/workflows/`. Other file types, such as `.vue`, `.html` or `.md`, are not searched. Files ignored by Git are skipped.

## Recovery after a crash

On startup, the reconciler asks Git and GitHub what happened to each flag instead of trusting its database.

| State | Action |
| --- | --- |
| `NOT_STARTED` | Run the surgery |
| `DIRTY_WORKTREE` | Reset the worktree and run the surgery again |
| `COMMITTED_UNPUSHED` | Push, then open a pull request |
| `PUSHED_NO_PR` | Open a pull request, unless one exists |
| `PR_OPEN` | Record its number and head commit, then go to the Sonar gate |
| `PR_ALREADY_MERGED` | Mark the flag merged and skip it |
| `TERMINAL` | Skip it |

- The reset runs only on `ghostflag/*` branches. Uncommitted work on any other branch stops the run with an error and is left alone.
- Once surgery has started on a flag, later scans no longer change its verdict.
- A pull request that someone closed without merging marks its flag `BLOCKED`. GhostFlag does not open another.

## License

MIT
