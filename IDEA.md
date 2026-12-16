# Design notes

## Semantics first

The brief defines the output as three sequential whole-text JS regex
replaces (keys → emails → cards), each pass seeing the previous output.
Every optimization below preserves that exactly; where a pass is not the
literal regex, equivalence is argued and then fuzz-tested against the
reference regexes.

## What profiling showed (1.82 MB practice log, latin1)

| pass | time |
|---|---|
| key regex | ~2.1 ms |
| email regex | ~68 ms |
| card regex | ~2.7–4.2 ms |
| latin1 decode | ~0.25 ms |
| UTF-8 decode | ~5.2 ms |

The email regex dominates because `[A-Za-z0-9._%+-]+@…` has no literal
prefix: the engine tries a greedy local part at nearly every word
character and backtracks through long tokens (hashes, ids, paths) that
never reach an `@`.

## Decisions

1. **Latin1 byte-preserving decode.** All pattern characters are ASCII;
   UTF-8 continuation/lead bytes are ≥ 0x80, hence non-word for `\b` and
   absent from every class — identical match behavior to the decoded
   text, one-byte V8 string, no decode/encode cost, byte-exact output.
   Saves ~12 ms vs UTF-8 (decode + two-byte string regex).
2. **Email pass as `@`-anchored scanner** (~0.7 ms vs ~68 ms).
   Equivalence: a match is determined by its `@`. For a fixed `@`, the
   domain outcome is independent of the local start, so a failing domain
   kills every start for that `@`, and a succeeding domain makes the
   leftmost start = start of the maximal local-char run ending at the
   `@` (bounded by the previous match's end, where regex search
   resumes). Visiting `@`s left to right via native `indexOf`, jumping
   past each match, yields exactly the regex's leftmost non-overlapping
   matches. Subtleties handled: failed `@` crossed by a later local run
   (`a@b@c.io` → `a@[EMAIL]`), `two@@mail.com` unchanged, domain greedy
   backtracking reproduced as "rightmost dot with ≥1 domain char before
   and ≥2 letters after, end after maximal letter run"
   (`a@b.co1` → `[EMAIL]1`, `a@b.com.x@y.org` → `[EMAIL][EMAIL]`).
   Output built by string concatenation (V8 ropes) beat parts+join
   (1.0 ms vs 2.1 ms); manual domain scan beat sticky-regex `exec`
   (0.7 ms vs 1.0 ms).
3. **Key/card passes stay regexes.** Hand scanners were built and
   fuzz-verified equivalent (key via `indexOf` on the three prefixes;
   card via digit-run starts, since `\b` forces candidate starts there
   and the 4×4 parse is deterministic) but lost badly: JS `charCodeAt`
   loops 7.6/18.2 ms vs Irregexp 2.1/2.7 ms. Rejected.
4. **Regex micro-forms** (identical language, measured): key
   `{12}[…]*` slightly beats `{12,}`; card `\d\d\d\d` groups beat
   `\d{4}` and the grouped `(?:\d{4}[- ]?){3}` form (2.7 vs 4.2 ms);
   non-capturing groups throughout. `[sp]k` alternation and separate
   per-prefix alternatives were within noise — kept the readable form.
5. **No pre-checks.** `indexOf('@')`/`includes('_')` guards to skip
   passes measured as pure overhead: real logs always contain all three
   pattern families, and the email scanner already starts with
   `indexOf('@')`.
6. **IO:** `readdirSync('/input')`, pick the `.in` file, sync read/write
   as latin1, create `/output` only on `ENOENT`. Stdin→stdout fallback
   only when `/input` is missing/empty (sample check); grading provides
   `/input` and closes stdin, so it cannot interfere. `node:fs` is the
   only import.

## Edge-case checklist (all tested)

- Match inside a word: `disk_usage_bytes_total` → `di[KEY]`
- Order interactions: key inside email (`john.[KEY]@corp.com`, no email),
  card glued to email (`alice@example.com4532…` → `[EMAIL][CARD]`),
  key then email (`[KEY][EMAIL]`)
- Email backtracking: `a@b.co1`, `a@b.com.x@y.org`, `a@b@c.io`,
  `two@@mail.com`, `a@..co` matches, `a@.co` doesn't, `x@y.com.` → `[EMAIL].`
- Case sensitivity: `SK_`/`Pk_`/`MFK_` never keys; email any case
- `\b` ASCII-only: `x4532…`, `_4532…` no card; `é4532…é` card
- Card gaps: every mix of `-`/space/none; `…-3333-4444` → `[CARD]-4444`;
  `1234 5678 9012 34567890` → `1234 [CARD]`; 15/17-digit runs untouched
- Near-misses: 11-char key tail, `bob@localhost`, `carol@10.0.0.1`
- Bytes preserved: CRLF, blank lines, trailing spaces, no final newline,
  non-ASCII (accents, CJK, emoji) untouched

## Verification

- 4/4 kit examples byte-for-byte (incl. 1.8 MB practice log)
- 33/33 documented edge cases
- 300k randomized differential-fuzz cases through shipped `main.ts` vs
  the 3-regex reference (char-soup + structured fragments), 0 mismatches;
  300k additional per-pass fuzz cases for the email scanner, 0 mismatches
- Synthetic 2 MB log: correct vs reference; compute ~9–10 ms in-process
  on the practice log vs ~83–89 ms for the naive UTF-8 + 3-regex version
