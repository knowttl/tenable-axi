import { expect, test } from "vitest";
import { REDACTED, redactSecretText, replaceForms, SecretRedactor } from "../src/redact.js";

// Text secret patterns against already hidden values, and the tool's own keys
// in percent escapes of any case. Synthetic values only.
const MARK = "\u{F8FF}synthetic-mark\u{F8FF}";
const PLACEHOLDERS = [REDACTED, "[REDACTED]", MARK];
// The patterns as main applies them, which replace every match.
const MAIN_PATTERNS = [/(\bAccountKey=)[^;\s]+/gi, /([?&]sig=)[^&\s#]+/gi,
  /(\b(?:access_|id_|refresh_|auth_|bearer_)?token=)[^&\s#;]+/gi, /(\bAuthorization:[ \t]*Bearer[ \t]+)[^\s,;]+/gi, /(\bX-ApiKeys:[ \t]*)[^\r\n]+/gi];
const main = (text: string) => MAIN_PATTERNS.reduce((result, pattern) => result.replace(pattern, `$1${MARK}`), text);

function random(seed: number) {
  return () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
}
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const PREFIXES = ["AccountKey=", "https://blob.invalid/x?sig=", "a?token=", "access_token=", "Authorization: Bearer ", "X-ApiKeys: "];
const SHAPES: ((p: string, s: string) => string)[] = [(p, s) => `${p}${s}`, (p, s) => `${s}${p}`, (p, s) => `${p}${s}${p}`,
  (p, s) => `${p},${s}`, (p, s) => `${p};${s}`, (p, s) => `${p} ${s}`, (p, s) => `accessKey=${p}; secretKey=${s}`, (p, s) => `${s}=${p}`,
  (p, s) => `token=${s}=${p}`, (p, s) => `"${p}"${s}`, (p, s) => `accessKey=${p}, ${s}`, (p, s) => `${p}, secret=${s}`];

test("hides every generated secret beside a placeholder at least where main hides it", () => {
  const next = random(20261224);
  let mainHid = 0;
  for (let round = 0; round < 400; round++) {
    const secret = Array.from({ length: 6 + Math.floor(next() * 20) }, () => ALPHABET[Math.floor(next() * ALPHABET.length)]).join("")
      + ["", "=", "=="][Math.floor(next() * 3)];
    for (const prefix of PREFIXES) for (const placeholder of PLACEHOLDERS) for (const shape of SHAPES) {
      const text = `${prefix}${shape(placeholder, secret)} end`;
      if (main(text).includes(secret)) continue;
      mainHid++;
      expect(redactSecretText(text, MARK), text).not.toContain(secret);
    }
  }
  expect(mainHid).toBeGreaterThan(400 * PREFIXES.length * PLACEHOLDERS.length * 5);
});

test.each([
  `X-ApiKeys: accessKey=${REDACTED}; secretKey=c2VjcmV0=`, `AccountKey=${REDACTED}YWJj=`, `x?sig=${REDACTED}YWJj=`,
  "token=[REDACTED],secret=real=", `Authorization: Bearer ${REDACTED}YWJj=`, `X-ApiKeys: realsecret=${REDACTED}`, `token=realsecret=${REDACTED}`,
])("hides %s as main does", (text) => {
  expect(redactSecretText(text, MARK)).toBe(main(text));
});

test.each([
  `token=${REDACTED}`, "token=[REDACTED]", `token=${MARK}`, `token="${REDACTED}"`, `token='[REDACTED]'`, `AccountKey=${REDACTED}`,
  `Authorization: Bearer ${MARK}`, `X-ApiKeys: accessKey=${REDACTED}; secretKey=${REDACTED}`,
  "X-ApiKeys: accessKey=[REDACTED]; secretKey=[REDACTED]", `X-ApiKeys: accessKey=${MARK}; secretKey=${MARK}`, `X-ApiKeys: ${REDACTED}`,
])("leaves %s alone because it is already hidden", (text) => {
  expect(redactSecretText(text, MARK)).toBe(text);
});

const mixed = (text: string) => encodeURIComponent(text).replace(/%[0-9A-F]{2}/g, (escape, at: number) => at % 2 ? escape.toLowerCase() : escape);

test("hides the tool's own key with percent escapes in mixed case, plain and base64, in text and in a stream", () => {
  const key = "synthetic?access>key/1+2";
  const redactor = new SecretRedactor();
  redactor.addCredential(key);
  const cores = [0, 1, 2].map((pad) => Buffer.from(`${"x".repeat(pad)}${key}tail`).toString("base64"));
  const forms = [mixed(key), ...cores.map(mixed)];
  expect(forms.join(" ")).toMatch(/%[0-9A-F][a-f]|%[a-f][0-9A-F]|%[0-9][a-f]/);
  const text = `head ${forms.join(" | ")} tail`;
  const shown = redactor.text(text);
  expect(shown).not.toContain(mixed(key));
  expect(shown).not.toMatch(/%3[fF]|%3[eE]/);
  const scrub = redactor.stream();
  const bytes = Buffer.from(text);
  const out: Buffer[] = [];
  for (let at = 0; at < bytes.length; at++) out.push(Buffer.from(scrub.push(bytes.subarray(at, at + 1))));
  out.push(Buffer.from(scrub.end()));
  expect(Buffer.concat(out).toString()).toBe(shown);
});

test.each(["%", "%2", "%2f", "%%", "100%a", "a%af"])("hides the tool's own key right after %s, in text and in a stream of any chunk size", (before) => {
  const header = `accessKey=${"0a".repeat(32)}; secretKey=${"fe".repeat(32)}`;
  for (const key of [header, "abc?def/ghi+1:2", "2f?bar>key/1+2", "key10?a>b/c+d~"]) {
    const redactor = new SecretRedactor();
    redactor.addCredential(key);
    for (const form of [mixed(key), encodeURIComponent(key), mixed(Buffer.from(key).toString("base64"))]) {
      const text = `x ${before}${form} ${before}`, shown = redactor.text(text);
      expect(shown).toContain(`${before}${REDACTED}`);
      expect(shown).not.toContain(form.slice(3, -8));
      for (const size of [1, 2, 3, 7, text.length]) {
        const scrub = redactor.stream(), out: Uint8Array[] = [];
        for (let at = 0; at < text.length; at += size) out.push(scrub.push(Buffer.from(text.slice(at, at + size))));
        expect(Buffer.concat([...out, scrub.end()]).toString()).toBe(shown);
      }
    }
  }
});

test("matches percent escapes in any case and every other character exactly", () => {
  expect(replaceForms("%2fbar%3F %2Fbar%3f", ["fbar%3F"], "[X]")).toBe("%2[X] %2Fbar%3f");
  expect(replaceForms("100%Abc 100%abc", ["100%abc"], "[X]")).toBe("[X] [X]");
  expect(replaceForms("a%3FB a%3fb A%3fb", ["a%3Fb"], "$&")).toBe("a%3FB $& A%3fb");
  expect(replaceForms("\u{1F600}%3f\uD800%3F", ["\uD800%3f"], "[X]")).toBe("\u{1F600}%3f[X]");
  expect(replaceForms("50%zz 50%ZZ", ["50%zz"], "[X]")).toBe("[X] 50%ZZ");
});
