import { randomUUID } from "node:crypto";
export const REDACTED = "***redacted***";
export const SHOW_SECRETS_HINT = "Secret values Tenable returned are shown as ***redacted***. Set showSecrets: true in the profile, or TENABLE_AXI_SHOW_SECRETS=true for an environment profile, to show them";

const VENDOR_FIELD = /^(?:password|passwd|pass[_-]?phrase|secret|access[_-]?key|secret[_-]?key|x-apikeys|api[_-]?key|scanner[_-]?key|linking[_-]?key|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|bearer[_-]?token|authorization|private[_-]?key|accountkey|sas[_-]?token)$/i;
const CLIENT_ID_FIELD = /^client[_-]?id$/i;
// A bare `key` is a secret only in a scanner object, which Tenable always gives
// a `linked` field, or directly under a scanner or linking key name.
const KEY_PARENT = /^(?:scanners?|linking(?:[_-]?keys?)?)$/i;
const KEY_SIBLING = /^(?:linked|(?:scanner|sensor)[_-]?(?:id|uuid))$/i;
// Secrets inside text and URLs. Each pattern starts at a literal, so every scan is linear.
const TEXT_SECRETS: readonly RegExp[] = [/(\bAccountKey=)[^;\s]+/gi, /([?&]sig=)[^&\s#]+/gi,
  /(\b(?:access_|id_|refresh_|auth_|bearer_)?token=)[^&\s#;]+/gi, /(\bAuthorization:[ \t]*Bearer[ \t]+)[^\s,;]+/gi, /(\bX-ApiKeys:[ \t]*)[^\r\n]+/gi];
// The text patterns of 0.1. A hosted run keeps hiding at least what they hid, so they do not change.
const FIRST_TEXT_SECRETS: readonly RegExp[] = [/(\bAccountKey=)[^;\s]+/gi, /([?&]sig=)[^&\s]+/gi];
// A credential-named value in error text, hidden with its name.
const ERROR_SECRET = /(?:accessKey|secretKey|api[_-]?key|authorization|password|token)["']?\s*[=:]\s*["']?[^\s,;}"']+/gi;

// Names a multi-value pattern such as X-ApiKeys: may carry before a placeholder.
const KNOWN_NAME = /^(?:accesskey|secretkey|token|(?:access|id|refresh|auth|bearer)_token|password|accountkey|sig)$/i;

// A text pattern leaves a value alone that is already hidden, by Tenable or
// by the registry, so the notice follows only new hidden values. A single
// value must be exactly a placeholder, optionally quoted. In a multi-value
// pattern every part must be a placeholder or a known name with one. Anything
// else is hidden as before.
const alreadyHidden = (value: string, marker: string, parts: boolean): boolean => {
  const exact = (text: string): boolean => {
    const bare = text.length > 1 && (text[0] === "\"" || text[0] === "'") && text.at(-1) === text[0] ? text.slice(1, -1) : text;
    return bare === REDACTED || bare === "[REDACTED]" || bare === marker || /^\*+$/.test(bare);
  };
  if (!parts) return exact(value);
  const pieces = value.split(/[\s;,]+/).filter(Boolean);
  return pieces.length > 0 && pieces.every((piece) => {
    const at = piece.indexOf("=");
    return exact(piece) || at > 0 && KNOWN_NAME.test(piece.slice(0, at)) && exact(piece.slice(at + 1));
  });
};

// A place in a text to hide. `vendor` marks a value hidden only because showSecrets is off.
// `overlap` marks an own secret that overlaps a longer one: it is hidden, but later rules still see its text.
type Hit = { start: number; end: number; vendor?: boolean; overlap?: boolean };
type Rule = (text: string) => Hit[];

// The places in order, with overlapping ones merged.
function merge(hits: Hit[]): Hit[] {
  const merged: Hit[] = [];
  for (const { start, end, vendor } of hits.sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && start < last.end) { last.end = Math.max(last.end, end); last.vendor ||= vendor; }
    else merged.push({ start, end, vendor });
  }
  return merged;
}

function replaceHits(text: string, hits: Hit[], marker: (hit: Hit) => string): string {
  if (!hits.length) return text;
  let result = "", end = 0;
  for (const hit of merge(hits)) { result += text.slice(end, hit.start) + marker(hit); end = hit.end; }
  return result + text.slice(end);
}

const mask = (text: string, hits: Hit[]): string => replaceHits(text, hits, ({ start, end }) => "*".repeat(end - start));

// Runs rules in turn and lists every place they hide in the original text. A
// rule sees what an earlier one hid as asterisks of the same length, which
// match as a placeholder does. `masked` is the text the next rule would see.
function scan(text: string, rules: readonly Rule[]): { hits: Hit[]; masked: string } {
  const found: Hit[] = [];
  for (const rule of rules) {
    const hits = rule(text);
    for (const hit of hits) found.push(hit);
    text = mask(text, hits.filter(({ overlap }) => !overlap));
  }
  return { hits: found, masked: text };
}

// Hides what a pattern matches after the name in its first group.
const patternRule = (pattern: RegExp, marker: string): Rule => (text) => {
  const hits: Hit[] = [];
  for (const { 0: match, 1: prefix = "", index } of text.matchAll(pattern)) {
    if (!prefix || !alreadyHidden(match.slice(prefix.length), marker, /^X-ApiKeys/i.test(prefix))) {
      hits.push({ start: index + prefix.length, end: index + match.length, vendor: true });
    }
  }
  return hits;
};

// The tool's own keys and the caller's own secrets, longest first: every form, and the forms 0.1 knew.
export type OwnForms = Readonly<{ all: readonly string[]; first: readonly string[] }>;
export const longestFirst = (forms: Iterable<string>): string[] => [...forms].sort((a, b) => b.length - a.length);

// 0.1 and the current rules each search the original text, and everything
// either finds is hidden, so a current rule cannot take away text a 0.1 rule needs.
const firstRules = (own: OwnForms, marker: string): Rule[] => [formRule(own.first, true), privateKeyRule, jwtRule(FIRST_JWT),
  ...FIRST_TEXT_SECRETS.map((pattern) => patternRule(pattern, marker))];
const currentRules = (own: OwnForms, marker: string): Rule[] => [formRule(own.all), privateKeyRule, jwtRule(JWT),
  ...TEXT_SECRETS.map((pattern) => patternRule(pattern, marker))];

// Vendor text with the tool's own keys, private key blocks, JWTs and secrets in text hidden.
export function redactSecretText(text: string, marker = REDACTED, own: OwnForms = { all: [], first: [] }): string {
  return replaceHits(text, [...scan(text, firstRules(own, marker)).hits, ...scan(text, currentRules(own, marker)).hits], (hit) => hit.vendor ? marker : REDACTED);
}

// The reason in an error, cut where 0.1 cut it at the latest.
export function redactErrorText(text: string, own: OwnForms, limit = 1000): string {
  const marker = "[REDACTED]", errorRule = patternRule(ERROR_SECRET, marker), spaced = (value: string) => value.replace(/[\x00-\x1f\x7f]/g, " ");
  const first = scan(text, [formRule(own.first, true), errorRule]);
  const current = scan(text, [...currentRules(own, marker), errorRule]);
  const cut = printedLength(merge(first.hits.filter(({ overlap }) => !overlap)), marker.length, limit);
  // An error inside a result passes the output rules after its own, with its line breaks turned into spaces.
  const hits = [...first.hits, ...scan(spaced(first.masked), firstRules(own, marker)).hits,
    ...current.hits, ...scan(spaced(current.masked), currentRules(own, marker)).hits];
  return spaced(replaceHits(text.slice(0, cut), hits.filter(({ start }) => start < cut), () => marker)).slice(0, limit);
}

// How much of the original text the first `limit` printed characters cover.
function printedLength(hits: readonly Hit[], marker: number, limit: number): number {
  let printed = 0, end = 0;
  for (const hit of hits) {
    if (printed + hit.start - end >= limit) break;
    printed += hit.start - end + marker;
    end = hit.end;
    if (printed >= limit) return end;
  }
  return end + limit - printed;
}

// A form to find in text. Its percent escapes match with their hex digits in
// any case, every other character exactly. The search looks for the longest
// part without such digits, so the text itself is never rewritten to match.
type Form = { text: string; anyCase: Set<number>; anchor: string; offset: number };

const compiled = new Map<string, Form>();
function compileForm(text: string): Form {
  const known = compiled.get(text);
  if (known) return known;
  const anyCase = new Set<number>();
  for (const { index } of text.matchAll(/%[0-9a-f]{2}/gi)) {
    for (const at of [index + 1, index + 2]) if (/[a-f]/i.test(text[at]!)) anyCase.add(at);
  }
  let offset = 0, length = 0;
  for (let start = 0, at = 0; at <= text.length; at++) {
    if (at < text.length && !anyCase.has(at)) continue;
    if (at - start > length) { offset = start; length = at - start; }
    start = at + 1;
  }
  const form = { text, anyCase, anchor: text.slice(offset, offset + length), offset };
  compiled.set(text, form);
  return form;
}

// Whether the first characters of the form stand at this place in the text.
function formAt(text: string, at: number, form: Form, size = form.text.length): boolean {
  if (at < 0 || at + size > text.length) return false;
  for (let index = 0; index < size; index++) {
    const found = text[at + index]!, wanted = form.text[index]!;
    if (found !== wanted && !(form.anyCase.has(index) && found.toLowerCase() === wanted.toLowerCase())) return false;
  }
  return true;
}

function indexOfForm(text: string, form: Form, from: number): number {
  for (let at = text.indexOf(form.anchor, from + form.offset); at !== -1; at = text.indexOf(form.anchor, at + 1)) {
    if (formAt(text, at - form.offset, form)) return at - form.offset;
  }
  return -1;
}

// Finds every form in the order given, each in one linear pass past what the
// earlier ones hid, and the places where a form overlaps an earlier one.
const formRule = (forms: readonly string[], exact = false): Rule => (text) => {
  const original = text;
  const hits: Hit[] = [];
  for (const form of forms) {
    const wanted = exact || !form.includes("%") ? undefined : compileForm(form);
    const find = (source: string, overlap: boolean): Hit[] => {
      const found: Hit[] = [], next = (from: number) => wanted ? indexOfForm(source, wanted, from) : source.indexOf(form, from);
      for (let at = next(0); at !== -1; at = next(at + form.length)) found.push({ start: at, end: at + form.length, overlap });
      return found;
    };
    const found = find(text, false);
    for (const hit of found) hits.push(hit);
    if (text !== original) for (const hit of find(original, true)) hits.push(hit);
    text = mask(text, found);
  }
  return hits;
};

export function replaceForms(text: string, forms: readonly string[], replacement: string): string {
  return replaceHits(text, formRule(forms)(text), () => replacement);
}

// The forms 0.1 knew: plain, JSON-escaped and percent-encoded.
export function plainForms(secret: string): string[] {
  return [secret, JSON.stringify(secret).slice(1, -1), ...secret.isWellFormed() ? [encodeURIComponent(secret)] : []];
}

// The forms of the tool's own key that output never shows: plain,
// JSON-escaped and percent-encoded, and for a key of at least eight
// characters its base64 and base64url forms in each of the three byte
// alignments, so they are found inside longer encoded text too, also
// percent-encoded or JSON-escaped.
export function credentialForms(secret: string): string[] {
  const forms = plainForms(secret);
  if (secret.length < MIN_REGISTERED_SECRET) return forms;
  const bytes = Buffer.from(secret);
  for (const offset of [0, 1, 2]) {
    const core = Buffer.concat([Buffer.alloc(offset), bytes]).toString("base64")
      .slice(Math.ceil(offset * 8 / 6), Math.floor((offset + bytes.length) * 8 / 6));
    forms.push(core, core.replaceAll("+", "-").replaceAll("/", "_"), encodeURIComponent(core), core.replaceAll("/", "\\/"));
  }
  return forms;
}

type RawJson = { rawJSON: string };
const json = JSON as unknown as { isRawJSON(value: unknown): value is RawJson; rawJSON(text: string): RawJson };
// Parses JSON keeping every number that would lose digits as its source text.
export function parseExact(text: string): unknown {
  return (JSON.parse as (text: string, reviver: (key: string, value: unknown, context?: { source?: string }) => unknown) => unknown)(text,
    (_key, value, context) => typeof value === "number" && context?.source !== undefined && String(value) !== context.source
      ? json.rawJSON(context.source) : value);
}
const CALLER_FIELD = /password|passwd|pass.?phrase|secret|token|api.?key|access.?key|private.?key|credential|authorization/i;
const PRIVATE_KEY_BEGIN = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g;
const PRIVATE_KEY_END = /-----END (?:[A-Z]+ )*PRIVATE KEY-----/g;
// Only values long enough to be unambiguous are registered for text replacement.
const MIN_REGISTERED_SECRET = 8;

// Each private key block ends at the first END marker after it. Once no END
// marker follows, none can follow a later BEGIN either, so the scan stops:
// one pass, linear in the text.
const privateKeyRule: Rule = (text) => {
  const begin = new RegExp(PRIVATE_KEY_BEGIN), close = new RegExp(PRIVATE_KEY_END), hits: Hit[] = [];
  for (let match = begin.exec(text); match !== null; match = begin.exec(text)) {
    close.lastIndex = begin.lastIndex;
    if (!close.test(text)) break;
    hits.push({ start: match.index, end: close.lastIndex });
    begin.lastIndex = close.lastIndex;
  }
  return hits;
};

const JWT = /\beyJ[\w-]+(\.[\w-]+\.[\w-]+)?/g;
// 0.1 could start inside a longer dotted run, so this one hides the run to its end.
const FIRST_JWT = /\beyJ[\w-]+((?:\.[\w-]+){2,})?/g;
const jwtRule = (pattern: RegExp): Rule => (text) => {
  const hits: Hit[] = [];
  for (const { 0: match, 1: rest, index } of text.matchAll(pattern)) if (rest !== undefined) hits.push({ start: index, end: index + match.length });
  return hits;
};

export const redactPrivateKeys = (text: string): string => replaceHits(text, privateKeyRule(text), () => REDACTED);
export const redactJwts = (text: string): string => replaceHits(text, jwtRule(JWT)(text), () => REDACTED);

// A registry belongs to one invocation and is shared with the sink and journal.
// The tool's own keys are always replaced. Secret values Tenable returns are
// hidden unless the selected profile turns showSecrets on, and private key
// blocks and JWTs stay hidden either way.
export class SecretRedactor {
  showSecrets = false;
  // Stands for a value hidden only because showSecrets is off, until output is
  // printed. Then it becomes the marker, and only then is the notice due. It
  // is new for each invocation, so text Tenable returns cannot forge it.
  private readonly hidden = `\u{F8FF}${randomUUID()}\u{F8FF}`;
  private readonly secrets = new Set<string>();
  // The forms 0.1 registered: all but the caller's own input and the base64 forms.
  private readonly first = new Set<string>();
  private sorted: OwnForms | undefined;

  add(secret: string | undefined): void {
    if (secret) this.register(plainForms(secret), plainForms(secret));
  }

  addCredential(secret: string | undefined): void {
    if (secret) this.register(credentialForms(secret), plainForms(secret));
  }

  private register(forms: readonly string[], first: readonly string[]): void {
    for (const form of forms) this.secrets.add(form);
    for (const form of first) this.first.add(form);
    this.sorted = undefined;
  }

  private own(): OwnForms {
    return this.sorted ??= { all: longestFirst(this.secrets), first: longestFirst(this.first) };
  }

  // The caller's own credential-named input values, so an echo never shows them.
  callerSecrets(value: unknown): void {
    if (Array.isArray(value)) value.forEach((child) => this.callerSecrets(child));
    else if (value && typeof value === "object") for (const [key, child] of Object.entries(value)) {
      if (CALLER_FIELD.test(key) && typeof child === "string" && child.length >= MIN_REGISTERED_SECRET) this.register(plainForms(child), []);
      else this.callerSecrets(child);
    }
  }

  text(value: string): string {
    return replaceForms(value, this.own().all, REDACTED);
  }

  value(value: unknown): unknown {
    if (typeof value === "string") return this.text(value);
    if (Array.isArray(value)) return value.map((child) => this.value(child));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [this.text(key), this.value(child)]));
    return value;
  }

  // `hide` keeps vendor secrets hidden whatever the switch says, for write previews.
  payload(value: unknown, options: { hide?: boolean } = {}): unknown {
    const hide = options.hide === true || !this.showSecrets, marker = options.hide ? REDACTED : this.hidden;
    const walk = (child: unknown, parent?: string): unknown => {
      if (typeof child === "string") return hide ? redactSecretText(child, marker, this.own()) : redactJwts(redactPrivateKeys(this.text(child)));
      if (Array.isArray(child)) return child.map((item) => walk(item, parent));
      if (!child || typeof child !== "object" || json.isRawJSON(child)) return child;
      const entries = Object.entries(child);
      const holdsValue = (item: unknown) => item !== null && typeof item !== "boolean" && typeof item !== "number";
      const paired = entries.some(([key, item]) => VENDOR_FIELD.test(key) && holdsValue(item));
      const keyed = KEY_PARENT.test(parent ?? "") || entries.some(([key]) => KEY_SIBLING.test(key));
      const secret = (key: string, item: unknown) => VENDOR_FIELD.test(key) && this.present(item)
        || key === "tokens" && Array.isArray(item) && item.length > 0 && item.every((token) => typeof token === "string")
        || key === "key" && keyed && this.present(item) || paired && CLIENT_ID_FIELD.test(key) && this.present(item);
      return Object.fromEntries(entries.map(([key, item]) => [this.text(key), hide && secret(key, item) ? marker : walk(item, key)]));
    };
    return walk(value);
  }

  // A long text cut for a preview. The cut never splits a hidden value, and a
  // hidden value past the cut is still shown as hidden.
  truncate(value: string, limit: number): { text: string; length: number } | undefined {
    const length = this.finish(value).value.length;
    if (length <= limit) return undefined;
    let end = Math.min(limit, value.length);
    for (let pass = 0; pass < 2; pass++) for (const token of [this.hidden, REDACTED]) {
      const start = value.lastIndexOf(token, end - 1);
      if (start !== -1 && start + token.length > end) end = start + token.length;
    }
    const text = value.slice(0, end);
    return { text: !text.includes(this.hidden) && value.includes(this.hidden, end) ? `${text}${this.hidden}` : text, length };
  }

  // Streams bytes with the tool's own keys and the caller's own secrets
  // replaced, also when one is split over two chunks. Bytes are compared as
  // latin1 text, which maps each byte to one character.
  stream(): { push(chunk: Uint8Array): Uint8Array; end(): Uint8Array } {
    const forms = [...this.secrets].map((secret) => Buffer.from(secret).toString("latin1")).sort((a, b) => b.length - a.length);
    const longest = forms[0]?.length ?? 0;
    const replace = (text: string) => replaceForms(text, forms, REDACTED);
    const needles = forms.map(compileForm);
    let held = "";
    return {
      push: (chunk) => {
        if (!longest) return chunk;
        const text = held + Buffer.from(chunk).toString("latin1");
        // Hold back only a tail that could start a secret.
        let hold = 0;
        for (const form of needles) {
          for (let size = Math.min(form.text.length - 1, text.length); size > hold; size--) {
            if (formAt(text, text.length - size, form, size)) { hold = size; break; }
          }
        }
        let cut = text.length - hold;
        // Move the cut before any secret it would split, until none is split.
        for (let moved = true; moved;) {
          moved = false;
          for (const form of needles) {
            const start = indexOfForm(text, form, Math.max(0, cut - form.text.length + 1));
            if (start !== -1 && start < cut) { cut = start; moved = true; }
          }
        }
        held = text.slice(cut);
        return Buffer.from(replace(text.slice(0, cut)), "latin1");
      },
      end: () => { const rest = Buffer.from(replace(held), "latin1"); held = ""; return rest; },
    };
  }

  // The preview text every command prints for a long value.
  shorten(value: string, limit = 1000): string | undefined {
    const cut = this.truncate(value, limit);
    return cut && `${cut.text}... (truncated, ${cut.length} chars total)`;
  }

  // A value for a cursor. Hidden values become the placeholder, and their places
  // are listed so a later run can show them as hidden again.
  seal(value: unknown): { value: unknown; hidden: (string | number)[][] } {
    const hidden: (string | number)[][] = [];
    const visit = (child: unknown, path: (string | number)[]): unknown => {
      if (typeof child === "string") {
        if (!child.includes(this.hidden)) return child;
        hidden.push(path);
        return child.replaceAll(this.hidden, REDACTED);
      }
      if (Array.isArray(child)) return child.map((item, index) => visit(item, [...path, index]));
      if (child && typeof child === "object") return Object.fromEntries(Object.entries(child).map(([key, item]) => [key, visit(item, [...path, key])]));
      return child;
    };
    return { value: visit(value, []), hidden };
  }

  unseal(value: unknown, hidden: readonly (readonly (string | number)[])[] = []): unknown {
    // With the switch on now, a value an earlier run hid stays the placeholder, without a notice.
    if (this.showSecrets) return value;
    const copy = structuredClone(value);
    for (const path of hidden) {
      let parent: unknown = copy;
      for (const step of path.slice(0, -1)) parent = parent && typeof parent === "object" ? (parent as Record<string | number, unknown>)[step] : undefined;
      const last = path.at(-1);
      if (last === undefined || !parent || typeof parent !== "object" || !Object.hasOwn(parent, last)) continue;
      const item = (parent as Record<string | number, unknown>)[last];
      if (typeof item === "string") (parent as Record<string | number, unknown>)[last] = item.replaceAll(REDACTED, this.hidden);
    }
    return copy;
  }

  private present(value: unknown): boolean {
    return value !== null && value !== undefined && value !== "" && value !== REDACTED && value !== this.hidden;
  }

  // Output as printed, and whether it holds a value hidden only because showSecrets is off.
  finish<T>(value: T): { value: T; hidden: boolean } {
    let hidden = false;
    const visit = (child: unknown): unknown => {
      if (typeof child === "string") {
        if (!child.includes(this.hidden)) return child;
        hidden = true;
        return child.replaceAll(this.hidden, REDACTED);
      }
      if (Array.isArray(child)) return child.map(visit);
      if (child && typeof child === "object" && !json.isRawJSON(child)) return Object.fromEntries(Object.entries(child).map(([key, item]) => [visit(key) as string, visit(item)]));
      return child;
    };
    return { value: visit(value) as T, hidden };
  }
}
