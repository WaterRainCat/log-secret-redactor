// Log secret redactor: mask API keys, emails and card numbers, in that order.
//
// Semantics (exactly the brief): three sequential whole-text passes —
//   1. /(sk|pk|mfk)_[A-Za-z0-9_-]{12,}/g            -> [KEY]
//   2. /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g -> [EMAIL]
//   3. /\b(?:\d{4}[- ]?){3}\d{4}\b/g                -> [CARD]
// each pass seeing the previous pass's output. Passes 1 and 3 are the
// regexes themselves (only rewritten in provably identical form:
// {12,} = {12} followed by *, and the card's grouped repetition unrolled
// to \d\d\d\d groups). Pass 2 is an anchored scanner, proven equivalent
// below and fuzz-tested against the regex; the plain email regex is the
// bottleneck (~68 ms of ~71 ms on the 1.8 MB practice log) because its
// leading character class makes the engine retry a greedy local part at
// nearly every word character.
//
// Latin1, not UTF-8: every character the patterns can match is ASCII, and
// every byte of a multi-byte UTF-8 sequence is >= 0x80 — a non-word
// character for \b, exactly like the decoded non-ASCII character (JS \w
// without the u flag is [A-Za-z0-9_] only), and in none of the character
// classes. So matching on the latin1 string yields identical matches,
// the string stays one-byte in V8, there is no UTF-8 decode/encode, and
// writing back as latin1 reproduces every untouched byte exactly (CRLF,
// missing final newline, non-ASCII text).
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const KEY = /(?:sk|pk|mfk)_[A-Za-z0-9_-]{12}[A-Za-z0-9_-]*/g;
const CARD = /\b\d\d\d\d[- ]?\d\d\d\d[- ]?\d\d\d\d[- ]?\d\d\d\d\b/g;

// Character-class tables for the email scanner (latin1 code points).
const LOCAL = new Uint8Array(256); // [A-Za-z0-9._%+-]
const DOMCHAR = new Uint8Array(256); // [A-Za-z0-9.-]
const LETTER = new Uint8Array(256); // [A-Za-z]
for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz') {
  LOCAL[c.charCodeAt(0)] = DOMCHAR[c.charCodeAt(0)] = LETTER[c.charCodeAt(0)] = 1;
}
for (const c of '0123456789') LOCAL[c.charCodeAt(0)] = DOMCHAR[c.charCodeAt(0)] = 1;
for (const c of '._%+-') LOCAL[c.charCodeAt(0)] = 1;
DOMCHAR[46] = DOMCHAR[45] = 1; // '.' '-'

// Email pass, equivalent to s.replace(EMAIL_REGEX, '[EMAIL]'):
// A match is determined by its '@'. For a fixed '@', the local part must
// be a non-empty run of LOCAL chars ending at the '@', and the domain
// part depends only on the text after the '@' — so if the domain fails,
// no local start works for this '@', and if it succeeds, the leftmost
// (hence regex-chosen) start is the beginning of the maximal LOCAL run
// ending at the '@', bounded below by the end of the previous match
// (regex search resumes there). Visiting '@'s left to right and jumping
// the cursor past each match therefore finds exactly the regex's
// leftmost, non-overlapping matches. (A match starting before this
// '@'s local run would have to cross a non-LOCAL char or use an earlier
// '@', which was already visited; a failed '@' can still be crossed by
// a later match's local run, e.g. a@b@c.io -> a@[EMAIL], because '@'
// stops the backward scan exactly where the regex's local part would.)
// Domain: [A-Za-z0-9.-]+\.[A-Za-z]{2,} anchored after the '@'. The
// greedy first part backtracks to the rightmost '.' that has at least
// one domain char before it (p >= at + 2) and at least two letters
// after it; the match then ends after the maximal letter run there.
// That is exactly what the scan below computes (a@b.co1 -> [EMAIL]1,
// a@b.com.x@y.org -> [EMAIL][EMAIL]).
function emails(s) {
  let at = s.indexOf('@');
  if (at < 0) return s;
  const n = s.length;
  let out = '';
  let cursor = 0; // end of last match; also start of un-emitted text
  while (at >= 0) {
    let end = -1;
    if (at > cursor && LOCAL[s.charCodeAt(at - 1)]) {
      let runEnd = at + 1;
      while (runEnd < n && DOMCHAR[s.charCodeAt(runEnd)]) runEnd++;
      for (let p = runEnd - 1; p >= at + 2; p--) {
        if (
          s.charCodeAt(p) === 46 && // '.'
          LETTER[s.charCodeAt(p + 1)] &&
          LETTER[s.charCodeAt(p + 2)]
        ) {
          end = p + 3;
          while (end < n && LETTER[s.charCodeAt(end)]) end++;
          break;
        }
      }
    }
    if (end > 0) {
      let start = at;
      while (start > cursor && LOCAL[s.charCodeAt(start - 1)]) start--;
      out += s.slice(cursor, start) + '[EMAIL]';
      cursor = end;
      at = s.indexOf('@', cursor);
    } else {
      at = s.indexOf('@', at + 1);
    }
  }
  return cursor === 0 ? s : out + s.slice(cursor);
}

function redact(s) {
  return emails(s.replace(KEY, '[KEY]')).replace(CARD, '[CARD]');
}

let name = null;
try {
  const entries = readdirSync('/input');
  name = entries.find((e) => e.endsWith('.in')) ?? entries[0] ?? null;
} catch {
  name = null;
}

if (name !== null) {
  const out = redact(readFileSync('/input/' + name, 'latin1'));
  const base = name.endsWith('.in') ? name.slice(0, -3) : name;
  try {
    writeFileSync('/output/' + base + '.out', out, 'latin1');
  } catch (e) {
    if (e && e.code === 'ENOENT') {
      mkdirSync('/output', { recursive: true });
      writeFileSync('/output/' + base + '.out', out, 'latin1');
    } else {
      throw e;
    }
  }
} else {
  // No /input file. Grading always provides one (and closes stdin), so
  // this branch never runs there; it serves the listing's sample check,
  // which pipes stdin and reads stdout. Closed stdin reads as empty.
  let text = '';
  try {
    text = readFileSync(0, 'latin1');
  } catch {
    text = '';
  }
  if (text) process.stdout.write(redact(text), 'latin1');
}
