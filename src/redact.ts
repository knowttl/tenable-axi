import { randomUUID } from "node:crypto";
export const REDACTED = "***redacted***";
export const SHOW_SECRETS_HINT = "Secret values Tenable returned are shown as ***redacted***. Set showSecrets: true in the profile, or TENABLE_AXI_SHOW_SECRETS=true for an environment profile, to show them";

const VENDOR_FIELD = /^(?:password|secret|access[_-]?key|secret[_-]?key|x-apikeys|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|authorization|private[_-]?key|accountkey|sas[_-]?token)$/i;
const CALLER_FIELD = /password|passwd|pass.?phrase|secret|token|api.?key|access.?key|private.?key|credential|authorization/i;
const PRIVATE_KEY_BEGIN = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g;
const PRIVATE_KEY_END = /-----END (?:[A-Z]+ )*PRIVATE KEY-----/g;
// Only values long enough to be unambiguous are registered for text replacement.
const MIN_REGISTERED_SECRET = 8;

// Each private key block ends at the first END marker after it. Once no END
// marker follows, none can follow a later BEGIN either, so the scan stops:
// one pass, linear in the text.
export function redactPrivateKeys(text: string): string {
  const begin = new RegExp(PRIVATE_KEY_BEGIN), close = new RegExp(PRIVATE_KEY_END);
  let result = "", end = 0;
  for (let match = begin.exec(text); match !== null; match = begin.exec(text)) {
    close.lastIndex = begin.lastIndex;
    if (!close.test(text)) break;
    result += text.slice(end, match.index) + REDACTED;
    end = begin.lastIndex = close.lastIndex;
  }
  return result + text.slice(end);
}

export function redactJwts(text: string): string {
  return text.replace(/\beyJ[\w-]+(\.[\w-]+\.[\w-]+)?/g, (run, rest?: string) => rest === undefined ? run : REDACTED);
}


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
  private sorted: string[] | undefined;

  add(secret: string | undefined): void {
    if (!secret) return;
    this.secrets.add(secret);
    this.secrets.add(JSON.stringify(secret).slice(1, -1));
    if (secret.isWellFormed()) this.secrets.add(encodeURIComponent(secret));
    this.sorted = undefined;
  }

  // Base64 and base64url forms of the tool's own keys, in each of the three
  // byte alignments, so they are found inside longer encoded text too, also
  // URL-encoded or JSON-escaped.
  addCredential(secret: string | undefined): void {
    this.add(secret);
    if (!secret || secret.length < MIN_REGISTERED_SECRET) return;
    const bytes = Buffer.from(secret);
    for (const offset of [0, 1, 2]) {
      const core = Buffer.concat([Buffer.alloc(offset), bytes]).toString("base64")
        .slice(Math.ceil(offset * 8 / 6), Math.floor((offset + bytes.length) * 8 / 6));
      for (const form of [core, core.replaceAll("+", "-").replaceAll("/", "_"), encodeURIComponent(core), core.replaceAll("/", "\\/")]) this.secrets.add(form);
    }
    this.sorted = undefined;
  }

  // The caller's own credential-named input values, so an echo never shows them.
  callerSecrets(value: unknown): void {
    if (Array.isArray(value)) value.forEach((child) => this.callerSecrets(child));
    else if (value && typeof value === "object") for (const [key, child] of Object.entries(value)) {
      if (CALLER_FIELD.test(key) && typeof child === "string" && child.length >= MIN_REGISTERED_SECRET) this.add(child);
      else this.callerSecrets(child);
    }
  }

  text(value: string): string {
    this.sorted ??= [...this.secrets].sort((a, b) => b.length - a.length);
    for (const secret of this.sorted) value = value.split(secret).join(REDACTED);
    return value;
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
    if (typeof value === "string") {
      const text = redactJwts(redactPrivateKeys(this.text(value)));
      return hide ? text.replace(/(\bAccountKey=)[^;\s]+/gi, `$1${marker}`).replace(/([?&]sig=)[^&\s]+/gi, `$1${marker}`) : text;
    }
    if (Array.isArray(value)) return value.map((child) => this.payload(child, options));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) =>
      [this.text(key), hide && VENDOR_FIELD.test(key) && this.present(child) ? marker : this.payload(child, options)]));
    return value;
  }

  private present(value: unknown): boolean {
    return value !== null && value !== undefined && value !== "" && value !== REDACTED && value !== this.hidden;
  }

  // Output as printed, and whether it holds a value hidden only because showSecrets is off.
  finish(value: unknown): { value: unknown; hidden: boolean } {
    let hidden = false;
    const visit = (child: unknown): unknown => {
      if (typeof child === "string") {
        if (!child.includes(this.hidden)) return child;
        hidden = true;
        return child.replaceAll(this.hidden, REDACTED);
      }
      if (Array.isArray(child)) return child.map(visit);
      if (child && typeof child === "object") return Object.fromEntries(Object.entries(child).map(([key, item]) => [visit(key) as string, visit(item)]));
      return child;
    };
    return { value: visit(value), hidden };
  }
}
