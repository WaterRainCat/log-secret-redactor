# Log Secret Redactor

[![make.fun · u-bryanphan-fastest-log-secret-redactor-mask-pii-keys-6f4a7b4f](https://make.fun/badge/u-bryanphan-fastest-log-secret-redactor-mask-pii-keys-6f4a7b4f.svg)](https://make.fun/bounty/u-bryanphan-fastest-log-secret-redactor-mask-pii-keys-6f4a7b4f?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-log-secret-redactor-mask-pii-keys-6f4a7b4f)
[![rank](https://make.fun/badge/u-bryanphan-fastest-log-secret-redactor-mask-pii-keys-6f4a7b4f/WaterRainCat/log-secret-redactor/rank.svg)](https://make.fun/bounty/u-bryanphan-fastest-log-secret-redactor-mask-pii-keys-6f4a7b4f/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-log-secret-redactor-mask-pii-keys-6f4a7b4f)
[![reward](https://make.fun/badge/u-bryanphan-fastest-log-secret-redactor-mask-pii-keys-6f4a7b4f/WaterRainCat/log-secret-redactor/reward.svg)](https://make.fun/bounty/u-bryanphan-fastest-log-secret-redactor-mask-pii-keys-6f4a7b4f?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-log-secret-redactor-mask-pii-keys-6f4a7b4f)

Masks API keys, email addresses and card numbers in a log, in that order,
leaving every other byte exactly as it was. Semantics are the brief's three
sequential whole-text regex replaces:

1. `/(sk|pk|mfk)_[A-Za-z0-9_-]{12,}/g` → `[KEY]`
2. `/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g` → `[EMAIL]`
3. `/\b(?:\d{4}[- ]?){3}\d{4}\b/g` → `[CARD]`

each pass seeing the previous pass's output (so a key inside an email kills
the email, and a card glued to an email's last letter becomes visible once
the email is `[EMAIL]`).

## Approach

- **Latin1 instead of UTF-8.** Every character the patterns can match is
  ASCII, and every byte of a multi-byte UTF-8 sequence is ≥ 0x80 — a
  non-word character for `\b`, exactly like the decoded non-ASCII character
  (JS `\w` without the `u` flag is `[A-Za-z0-9_]` only), and in none of the
  character classes. Matching on the latin1 string therefore yields
  identical matches, keeps the string one-byte in V8, skips UTF-8
  decode/encode entirely, and writing back as latin1 reproduces untouched
  bytes exactly (CRLF, missing final newline, non-ASCII text).
- **Keys and cards use the regexes themselves**, rewritten only in provably
  identical form (`{12,}` → `{12}` + `*`; the card's grouped repetition
  unrolled to `\d\d\d\d` groups — both measured faster in V8). Hand-written
  JS scanners for these passes were benchmarked and lost to Irregexp
  (key 7.6 ms vs 2.1 ms, card 18.2 ms vs 2.7 ms on the practice log).
- **Emails use an `@`-anchored scanner**, because the plain email regex is
  the bottleneck: its leading character class makes the engine retry a
  greedy local part at nearly every word character (~68 ms of the naive
  ~71 ms on the 1.8 MB practice log). A match is determined by its `@`:
  if the domain after it fails, no local start works for that `@`; if it
  succeeds, the leftmost start is the beginning of the maximal local-char
  run ending at the `@`. The domain itself is resolved by the greedy
  backtracking rule directly: the rightmost `.` with ≥1 domain char before
  it and ≥2 letters after it, ending after the maximal letter run
  (`a@b.co1` → `[EMAIL]1`). Equivalence is argued in `main.ts` comments and
  fuzz-tested (below).
- Synchronous IO, `node:fs` only, no other imports.

## Benchmarks

Measured in-process on this machine (Node 24, shared CPU; grading is Node 22),
1.82 MB practice log from the kit, min/median of 100 runs after warmup:

| implementation | min | median |
|---|---|---|
| naive: UTF-8 decode + 3 spec regexes | 83 ms | 89 ms |
| latin1 + 3 spec regexes | 71 ms | 73 ms |
| **this entry** | **~9 ms** | **~10 ms** |

Per pass (latin1): key regex ~2.1 ms, email scanner ~0.7 ms (vs ~68 ms for
the email regex), card regex ~2.7 ms, latin1 decode ~0.25 ms. End-to-end
spawn wall time is dominated by Node startup (~160 ms here) and is well
under the 1.5 s cap.

## Correctness

- All 4 kit examples byte-for-byte, including the 1.8 MB practice log.
- 33 documented edge cases (matches inside words, key-in-email, card after
  email, case sensitivity, `\b` ASCII-only incl. `é…`, mixed card gaps,
  near-misses, CRLF, blank lines, no trailing newline).
- 300,000 randomized differential-fuzz cases through the shipped `main.ts`
  against the 3-regex reference implementation, plus 300,000 per-pass fuzz
  cases for the email scanner: zero mismatches.

## Run

Grading mode: reads the only file in `/input` (`<id>.in`), writes
`/output/<id>.out` (creating `/output` if needed):

```sh
node main.ts
```

If `/input` has no file, it falls back to stdin → stdout (the listing's
sample check); grading always provides `/input` and closes stdin, so the
fallback never triggers there:

```sh
echo 'user=alice@example.com card=4532-1111-2222-3333' | node main.ts
# user=[EMAIL] card=[CARD]
```

## Files

- `main.ts` — the whole program (plain JS, Node ≥ 22, stdlib only)
- `IDEA.md` — design notes, alternatives benchmarked and rejected
- `LICENSE` — MIT
