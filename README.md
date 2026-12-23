# GhostFlag

An overnight crew that removes stale feature flags from a JavaScript or TypeScript repository. It cleans up only flags that pass a strict safety policy, and it picks up where it stopped after a crash.

## How it works

For each approved flag, one at a time:

1. The **Archaeologist** and the **Classifier** find every reference and apply the five rules below. No language model is involved.
2. The **Surgeon** starts a `ghostflag/<flag-id>` branch from the newest `origin/main`. Plain Node code removes the entry from `flags.json`. Then `tirion --prompt` edits the code.
3. GhostFlag checks the result itself: the diff scope, a new AST scan, and the target's own `npm test`.
4. The **Gatekeeper** opens a pull request and waits for SonarQube Cloud to analyse that exact commit.
5. A passing pull request is labelled `ready-for-human-merge`, or merged if you chose `auto-merge`.

The crew runs on [Omega](https://github.com/future-agi/omega): an `AgentWorkflowRunner` graph per flag with checkpoints in SQLite, a `SubagentSupervisor` around Tirion, a `DurableRunDueTaskScheduler` for the ticks, and an `ActionEpisodeLedger` that remembers why flags were blocked.

### Prior art

Finding stale flags through the syntax tree is not new. [Piranha](https://github.com/uber/piranha), from Uber, does that and also rewrites the code with deterministic rules. GhostFlag uses deterministic analysis to select flags and to check results, and leaves the rewriting to a coding agent. What it adds is the overnight work around that: safety policy, crash recovery, pull requests, quality gate and report.

## Setup

Needs Node.js 22.18 or newer, Git, and a signed-in Tirion.

```
npm install
npm test
```

Then copy `.env.example` to `.env` and fill it in. The target repository needs:

- a local clone with its dependencies installed, no uncommitted changes, and an `origin` that Git can push to without asking for a password
- an `npm test` script that uses Vitest or Jest, so that GhostFlag can tell which test file failed
- a SonarQube Cloud project that analyses pull requests
- a GitHub token that can write pull requests and issues (for labels) and read checks. `auto-merge` also needs write access to contents.

GhostFlag switches branches in that clone while it works, so give it a clone of its own.

## Run a night shift

```
npm start               # ticks every 15 minutes for 8 hours
npm start -- --once     # a single tick
npm run report          # rebuild the morning report from the database
```

Ctrl+C stops it cleanly, and the next start continues. `NIGHT_SHIFT_HOURS` and `TICK_INTERVAL_MINUTES` change the timing.

| File | Contents |
| --- | --- |
| `runs/night-shift-<date>.log` | Every step, recovery and gate result with its UTC time |
| `runs/morning-report.md` and `.html` | The report, built only from the SQLite tables it names under each section |
| `.ghostflag/` | GhostFlag's database and Omega's own state |

## What a change must pass

- Only files in the Flag Manifest and `flags.json` changed.
- `flags.json` lost exactly one entry.
- No reference to the flag is left. Ids with a digit or punctuation, such as `FLAG_1`, must also be gone from comments and test titles.
- Test files only lost code. Every test that does not cover the losing value is still there, word for word.
- `npm test` passes. A failure in a test outside the manifest blocks the flag with `SURVIVING_TEST_FAILURE`, and nobody is asked to edit that test.
- For the exact head commit, the Sonar quality gate is `OK` and there are no new issues.
- Neither the AST complexity nor Sonar's cognitive complexity rose. Sonar analyses only the files a pull request changes, so GhostFlag compares those same files with `main`, not the project totals.

A failure that Tirion can fix gets one retry with the exact errors. The retry is written to SQLite before it starts, so a crash cannot grant another one. After that the flag is `BLOCKED`, and its pull request, if there is one, is labelled `ghostflag-blocked`. If Sonar does not finish within `SONAR_GATE_TIMEOUT_MS`, the flag is blocked too.

When GitHub, Sonar or Tirion's model provider cannot be reached, or Tirion stops before editing anything, the flag is not blocked. The next tick continues it.

With `MERGE_POLICY=pr-ready`, several pull requests can be open at once and all of them edit `flags.json`. After you merge one, rebase the others.

## flags.json

**GhostFlag does not talk to a flag service.** It reads a simulated export, a `flags.json` file, and trusts the rollouts and ages in it. For real use, generate that file from your flag service.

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

An optional `winningValue` (`true` or `false`) says which value to keep. Without it, a flag at 100 keeps `true` and a flag at 0 keeps `false`. A `winningValue` that contradicts the rollout blocks the flag.

The first removal rewrites `flags.json` with two-space indentation, so its diff can be larger than one entry.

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

### Pull the plug yourself

1. Run `npm start` and wait for a `TIRION_STARTED` line.
2. In a second PowerShell window in this folder, kill the process and everything it started:

   ```powershell
   $lock = Get-Content .ghostflag.lock | ConvertFrom-Json
   taskkill /F /T /PID $lock.pid
   ```

   Keep `/T`. Without it, Tirion survives and goes on editing the clone.
3. Run `npm start` again.

The log and the morning report then show `stale lock recovered (dead PID ...)`, a `RESUMED` line with the steps that were skipped, and `WORKTREE_RESET` if Tirion had already edited something. If the kill came after the commit, `SURGERY_SKIPPED` appears instead and Tirion does not run again.

## Live demo repository and run artifacts

- **Target demo repository:** [alzz-26/ghostflag-demo-shop](https://github.com/alzz-26/ghostflag-demo-shop) (public Node/Express repository connected to SonarQube Cloud, with 8 real merged cleanup PRs `#1`–`#8`, 6 safety-policy refusals, and 1 surviving-test block)
- **6.5-hour unattended run log + Pull-the-Plug recovery:** [runs/night-shift-2026-12-23.log](runs/night-shift-2026-12-23.log) (plus Run 1 in [runs/night-shift-2026-12-22.log](runs/night-shift-2026-12-22.log))
- **Morning report (generated solely from SQLite):** [runs/morning-report.md](runs/morning-report.md) and [runs/morning-report.html](runs/morning-report.html)

## Tools used

- **Tirion (by Sonar):** Primary coding agent used to build both `ghostflag` and `ghostflag-demo-shop`, and invoked headlessly (`tirion --prompt`) by Omega at runtime for every code change.
- **Omega (by Future AGI):** Multi-agent workflow orchestration (`AgentWorkflowRunner`), durable scheduling (`DurableRunDueTaskScheduler`), supervised coding worker (`SubagentSupervisor` / `CommandSubagentRunner`), and lesson memory (`ActionEpisodeLedger`).
- **SonarQube Cloud (by Sonar):** Continuous quality gate on `ghostflag` `main` and automated PR quality gate on `ghostflag-demo-shop`.
- **Antigravity:** Assisted with architecture review, seeding additional test flags in `ghostflag-demo-shop`, and resolving 5 SonarQube reliability findings on `ghostflag`.

## License

MIT
