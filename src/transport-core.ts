import { z } from "zod";
import { ResponseDiagnostics } from "./response-diagnostics.js";
import { percentForms, redactSecretText } from "./redact.js";

export const TENABLE_ORIGIN = "https://cloud.tenable.com";
export type ApiKeys = Readonly<{ accessKey: string; secretKey: string }>;
export type OperationBinding = Readonly<{
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  effect: "read" | "write";
  query: readonly string[];
  paging?: readonly string[];
  decoder: z.ZodType;
  responseMode?: "file";
  // Sent as a write but changes no Tenable data, so a refusal is not reported as a refused write.
  vendorRead?: true;
  permissionHelp: string;
  validationHelp: string;
}>;
export type RawRoute = Readonly<{ method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string }>;
export type RequestOptions = {
  pathParams?: Readonly<Record<string, string>>;
  query?: Readonly<Record<string, string | number | boolean | readonly string[]>>;
  body?: unknown;
  continuation?: string;
  signal?: AbortSignal;
  authorization?: unknown;
  retry?: false;
  raw?: RawRoute;
  rawOutput?: (contentType: string | null, signal: AbortSignal) => ((chunk: Uint8Array) => void | Promise<void>) | undefined | Promise<((chunk: Uint8Array) => void | Promise<void>) | undefined>;
  // Runs after the last streamed chunk, within the same deadline.
  rawEnd?: () => void | Promise<void>;
};
export type Transport = {
  prepare(operation: string, options?: RequestOptions): PreparedRequest;
  request(operation: string, options?: RequestOptions): Promise<{ status: number; body: unknown; contentType?: string | null }>;
};
export type PreparedRequest = Readonly<{ operation: string; method: string; url: string; body?: string; effect: "read" | "write" }>;
export type TransportOptions = { keys: ApiKeys; origin?: string };

export class TransportError extends Error {
  constructor(readonly error: {
    code: string; message: string; operation: string; status?: number; retryAfter?: number; auditId?: string;
    contentType?: string | null; shape?: readonly { path: string; type: string; count?: number; expected?: string }[];
    shapeTruncated?: boolean; issues?: readonly { path: string; received: string; expected: string; code?: string; pathTruncated?: boolean }[];
    issuePaths?: readonly string[]; issuePathsTruncated?: boolean;
  }, readonly help: readonly string[] = []) {
    super(error.message);
    this.name = "TransportError";
  }
  toJSON() { return { error: this.error, ...(this.help.length ? { help: this.help } : {}) }; }
}

const notSentErrors = new WeakSet<TransportError>();
// True only when the request failed before it was handed to the network.
export function wasNotSent(error: unknown): boolean {
  return error instanceof TransportError && notSentErrors.has(error);
}

// Internal construction seam. Production supplies only catalogue bindings and the
// native fetch; test support supplies synthetic bindings and a loopback adapter.
export function constructTransport(options: TransportOptions, dependencies: {
  bindings: Readonly<Record<string, OperationBinding>>;
  fetch: typeof globalThis.fetch;
  now?: () => number;
  consumeWriteAuthorization?: (authorization: unknown, request: {
    operation: string; method: string; url: string; body?: string;
  }) => boolean;
}): Transport {
  const fail = (code: string, message: string, operation = "transport", help: readonly string[] = [],
    details: Omit<Partial<TransportError["error"]>, "code" | "message" | "operation"> = {}): never => {
    throw new TransportError({ code, message, operation, ...details }, help);
  };
  const unknownOutcome = (operation: string): never => fail("OUTCOME_UNKNOWN", "Mutation outcome is unknown", operation,
    ["Read the target back before sending again; never replay"]);
  if ((options.origin ?? TENABLE_ORIGIN) !== TENABLE_ORIGIN) {
    fail("CONFIG_INVALID", "Origin must be exactly https://cloud.tenable.com");
  }
  const { accessKey, secretKey } = options.keys;
  if ([accessKey, secretKey].some((key) => !key || /[\s\x00-\x1f\x7f;=,]/u.test(key))) {
    fail("CONFIG_INVALID", "API keys must be nonempty and contain no header delimiters or control characters");
  }
  const header = `accessKey=${accessKey}; secretKey=${secretKey}`;
  const secrets = [accessKey, secretKey, header].flatMap((value) =>
    [value, JSON.stringify(value).slice(1, -1), ...percentForms(value)]).sort((a, b) => b.length - a.length);
  const redact = (text: string): string => {
    for (const secret of secrets) text = text.split(secret).join("[REDACTED]");
    return redactSecretText(text, "[REDACTED]").replace(/(?:accessKey|secretKey|api[_-]?key|authorization|password|token)["']?\s*[=:]\s*["']?[^\s,;}"']+/gi,
      "[REDACTED]").replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 1000);
  };
  // Snapshot caller-owned bindings and keys before the first asynchronous send.
  const bindings = Object.fromEntries(Object.entries(dependencies.bindings).map(([id, binding]) =>
    [id, { ...binding, query: [...binding.query], paging: [...(binding.paging ?? [])] }]));
  const now = dependencies.now ?? Date.now;
  const deadline = now() + 20_000;
  let requests = 0;
  let bytes = 0;
  const seen = new Set<string>();

  function destination(operation: string, binding: OperationBinding, input: RequestOptions): URL {
    const params = input.pathParams ?? {};
    const names = [...binding.path.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((match) => match[1]!);
    if (Object.keys(params).some((name) => !names.includes(name))) {
      fail("VALIDATION_ERROR", "Unexpected path parameter", operation);
    }
    const path = binding.path.replace(/\{([A-Za-z0-9_]+)\}/g, (_, name: string) => {
      const value = params[name];
      if (!value || /[\s\x00-\x1f\x7f/\\%]/u.test(value) || value === "." || value === "..") {
        fail("VALIDATION_ERROR", "Invalid or missing path parameter", operation);
      }
      return encodeURIComponent(value!);
    });
    if (!path.startsWith("/") || path.startsWith("//") || /[?#\\]/.test(path)
      || path.split("/").some((part) => part === "." || part === "..")) {
      fail("DESTINATION_DENIED", "Operation has an invalid route binding", operation);
    }
    const initial = new URL(path, TENABLE_ORIGIN);
    for (const [key, value] of Object.entries(input.query ?? {})) {
      if (!binding.query.includes(key)) fail("VALIDATION_ERROR", "Unsupported query parameter", operation);
      for (const item of Array.isArray(value) ? value : [value]) initial.searchParams.append(key, String(item));
    }
    if (input.continuation === undefined) return initial;
    const next = input.continuation;
    let url: URL;
    try { url = new URL(next, initial); }
    catch { return fail("DESTINATION_DENIED", "Invalid continuation destination", operation); }
    // Reject normalization tricks before URL parsing can hide traversal or ports.
    if (/[\\\x00-\x20\x7f#]/.test(next) || /%2e|%2f|%5c/i.test(next)
      || next.split(/[/?]/).some((part) => part === "." || part === "..")
      || (next.startsWith("https://") && !next.startsWith(`${TENABLE_ORIGIN}/`))
      || url.origin !== TENABLE_ORIGIN || url.username || url.password || url.hash || url.pathname !== path
      || [...url.searchParams.keys()].some((key) => !binding.query.includes(key)
        || url.searchParams.getAll(key).length !== 1)) {
      fail("DESTINATION_DENIED", "Continuation must retain the bound Tenable route", operation);
    }
    for (const key of new Set([...initial.searchParams.keys(), ...url.searchParams.keys()])) {
      if (!binding.paging?.includes(key) && initial.searchParams.get(key) !== url.searchParams.get(key)) {
        fail("DESTINATION_DENIED", "Continuation changed the request scope", operation);
      }
    }
    return url;
  }

  function resolve(operation: string, input: RequestOptions): OperationBinding {
    if (input.raw) {
      return { method: input.raw.method, path: input.raw.path, effect: input.raw.method === "GET" ? "read" : "write",
        query: Object.keys(input.query ?? {}), decoder: z.unknown(), permissionHelp: "Check that the key has the permission for this route",
        validationHelp: "Check the path, query and body against the Tenable API reference" };
    }
    const binding = Object.hasOwn(bindings, operation) ? bindings[operation] : undefined;
    if (!binding) fail("OPERATION_BLOCKED", "Operation has no executable catalogue binding");
    return binding!;
  }

  function prepare(operation: string, input: RequestOptions = {}): PreparedRequest {
    const binding = resolve(operation, input);
    const url = destination(operation, binding, input).href;
    const body = input.body === undefined ? undefined : JSON.stringify(input.body);
    return Object.freeze({ operation, method: binding.method, url, body, effect: binding.effect });
  }

  async function request(operation: string, input: RequestOptions = {}): Promise<{ status: number; body: unknown; contentType?: string | null }> {
    let handed = false;
    try { return await send(operation, input, () => { handed = true; }); }
    catch (error) {
      if (!handed && error instanceof TransportError) notSentErrors.add(error);
      throw error;
    }
  }

  async function send(operation: string, input: RequestOptions, handOff: () => void): Promise<{ status: number; body: unknown; contentType?: string | null }> {
    const { url, body } = prepare(operation, input);
    const record = resolve(operation, input);
    const canonical = new URL(url);
    canonical.searchParams.sort();
    const identity = JSON.stringify([operation, canonical.href, body]);
    if (input.continuation !== undefined && seen.has(identity)) {
      fail("CONTINUATION_REPEATED", "The server repeated a continuation", operation);
    }
    if (record.effect === "write" && !input.raw && !dependencies.consumeWriteAuthorization?.(input.authorization,
      { operation, method: record.method, url, body })) {
      fail("OPERATION_BLOCKED", "Writes require coordinator authorization", operation);
    }
    seen.add(identity);
    let lastRetryAfter: number | undefined;
    for (let attempt = 0; ; attempt++) {
      if (input.signal?.aborted) fail("REQUEST_CANCELLED", "Request was cancelled", operation);
      const remaining = deadline - now();
      if (remaining <= 0) fail("DEADLINE_EXCEEDED", "Invocation deadline exceeded", operation);
      if (requests >= 20) fail("REQUEST_BUDGET_EXCEEDED", "Invocation request budget exceeded", operation);
      requests++;
      const controller = new AbortController();
      const abort = () => controller.abort();
      input.signal?.addEventListener("abort", abort, { once: true });
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; controller.abort(); }, remaining);
      let response: Response;
      let text: string;
      let file: Buffer | undefined;
      let contents: Buffer;
      let streamed = false;
      const waitForOutput = async <T>(value: T | Promise<T>): Promise<T> => {
        let cancel!: () => void;
        const aborted = new Promise<never>((_, reject) => {
          cancel = () => reject(new Error("Request aborted"));
          controller.signal.addEventListener("abort", cancel, { once: true });
          if (controller.signal.aborted) cancel();
        });
        try { return await Promise.race([value, aborted]); }
        finally { controller.signal.removeEventListener("abort", cancel); }
      };
      try {
        handOff();
        response = await dependencies.fetch(url, {
          method: record.method, redirect: "error", signal: controller.signal,
          headers: { "X-ApiKeys": header, Accept: input.raw ? "*/*" : record.responseMode === "file" ? "application/octet-stream" : "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
          ...(body === undefined ? {} : { body }),
        });
        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel();
          fail("DESTINATION_DENIED", "Tenable redirects are refused", operation, [], { status: response.status });
        }
        const chunks: Uint8Array[] = [];
        const output = input.raw && response.status >= 200 && response.status < 300
          ? await waitForOutput(input.rawOutput?.(response.headers.get("content-type"), controller.signal)) : undefined;
        streamed = output !== undefined;
        const reader = response.body?.getReader();
        const downloading = (record.responseMode === "file" || !!input.raw) && response.status >= 200 && response.status < 300;
        const ceiling = downloading ? 128 * 1024 * 1024 : 20 * 1024 * 1024;
        if (downloading && Number(response.headers.get("content-length")) > ceiling) {
          await reader?.cancel();
          fail("BYTE_BUDGET_EXCEEDED", "Export encoded file exceeds 128 MiB", operation);
        }
        try {
          while (reader) {
            const chunk = await reader.read();
            if (chunk.done) break;
            bytes += chunk.value.byteLength;
            if (bytes > ceiling) {
              controller.abort();
              fail("BYTE_BUDGET_EXCEEDED", "Invocation decoded response byte budget exceeded", operation);
            }
            if (output) await waitForOutput(output(chunk.value));
            else chunks.push(chunk.value);
          }
          if (output && input.rawEnd) await waitForOutput(input.rawEnd());
        } finally { await reader?.cancel().catch(() => {}); }
        contents = Buffer.concat(chunks);
        if (record.responseMode === "file" && downloading) file = contents;
        text = record.responseMode === "file" && downloading ? "" : contents.toString("utf8");
      } catch (error) {
        if (record.effect === "write" && !(error instanceof TransportError && error.error.status !== undefined)) {
          unknownOutcome(operation);
        }
        if (error instanceof TransportError) throw error;
        const code = input.signal?.aborted ? "REQUEST_CANCELLED" : timedOut ? "DEADLINE_EXCEEDED" : "TRANSPORT_FAILED";
        fail(code, "Tenable request could not complete", operation, ["Check connectivity and retry the read when ready"]);
      } finally {
        clearTimeout(timer);
        input.signal?.removeEventListener("abort", abort);
      }
      if (input.signal?.aborted) {
        if (record.effect === "write") unknownOutcome(operation);
        fail("REQUEST_CANCELLED", "Request was cancelled", operation);
      }
      if (now() >= deadline) {
        if (record.effect === "write") unknownOutcome(operation);
        fail("DEADLINE_EXCEEDED", "Invocation deadline exceeded", operation);
      }
      if (response!.status >= 200 && response!.status < 300) {
        const contentType = response!.headers.get("content-type");
        if (input.raw) return { status: response!.status, body: streamed ? undefined : contents!, contentType };
        if (record.responseMode === "file") {
          if (response!.status === 204) fail("EXPORT_NOT_READY", "Export chunk is not ready; check status before downloading", operation);
          return { status: response!.status, body: file! };
        }
        let decoded: unknown;
        const diagnostics = new ResponseDiagnostics({ text: redact }, ["RESPONSE_INVALID"]);
        try { decoded = text! ? JSON.parse(text!) : undefined; }
        catch {
          diagnostics.record(response!.status, response!.headers, text!);
          fail("RESPONSE_INVALID", "Tenable response is not valid JSON", operation, [], diagnostics.forError({ code: "RESPONSE_INVALID" }));
        }
        const result = record.decoder.safeParse(decoded);
        if (!result.success) {
          diagnostics.record(response!.status, response!.headers, decoded);
          diagnostics.validationFailed(result.error.issues);
          fail("RESPONSE_INVALID", "Tenable response does not match the selected view", operation,
            ["Check the operation response contract; no result was inferred"], diagnostics.forError({ code: "RESPONSE_INVALID" }));
        }
        return { status: response!.status, body: result.data };
      }
      const status = response!.status;
      const delay = retryAfter(response!.headers.get("retry-after"), now());
      if (delay !== undefined) lastRetryAfter = delay;
      const retryable = input.retry !== false && record.effect === "read" && [429, 502, 503, 504].includes(status);
      const wait = delay ?? (attempt === 0 ? 250 : 500);
      if (retryable && attempt < 2 && requests < 20 && wait < deadline - now()) {
        await new Promise<void>((resolve, reject) => {
          const cancel = () => {
            clearTimeout(pause);
            reject(new TransportError({ code: "REQUEST_CANCELLED", message: "Request was cancelled", operation }));
          };
          const pause = setTimeout(() => { input.signal?.removeEventListener("abort", cancel); resolve(); }, wait);
          input.signal?.addEventListener("abort", cancel, { once: true });
          if (input.signal?.aborted) cancel();
        });
        continue;
      }
      const code = status === 401 ? "AUTH_REQUIRED" : status === 403 ? "PERMISSION_DENIED"
        : status === 404 ? "NOT_FOUND" : status === 429 ? "RATE_LIMITED"
          : [400, 409, 422].includes(status) ? "VALIDATION_ERROR" : "REQUEST_FAILED";
      const hint = status === 401 ? "Check both SecretRefs and run tenable-axi auth status"
        : status === 403 ? record.permissionHelp : status === 404 ? "Check the resource identifier and operation scope"
          : status === 429 ? "Retry after the reported delay; narrow reads to reduce requests" : record.validationHelp;
      const reason = errorMessage(text!);
      // A server error to a write says nothing about whether it was applied.
      if (record.effect === "write" && !record.vendorRead && status >= 500) fail("OUTCOME_UNKNOWN",
        redact(`Tenable answered the write with HTTP ${status}, so it may have been applied${reason ? `: ${reason}` : ""}`), operation,
        ["Read the target back before sending again; never replay"], { status });
      const message = record.effect === "write" && !record.vendorRead && (status === 401 || status === 403)
        ? `Tenable refused the write with HTTP ${status} and nothing was changed: ${reason ?? (status === 403 ? "not licensed or not permitted for this key" : "check both SecretRefs")}`
        : status === 403 ? "Not licensed or not permitted for this key" : reason ?? `Tenable returned HTTP ${status}`;
      fail(code, redact(message), operation, [hint], { status,
        ...(lastRetryAfter === undefined ? {} : { retryAfter: lastRetryAfter }) });
    }
  }
  return { prepare, request };
}

function retryAfter(value: string | null, now: number): number | undefined {
  if (value === null) return undefined;
  const text = value.trim();
  if (/^\d+$/.test(text)) {
    const seconds = Number(text);
    return Number.isSafeInteger(seconds * 1000) ? seconds * 1000 : undefined;
  }
  // The obsolete asctime HTTP-date has no zone but is defined in GMT.
  const asctimeForm = /^[A-Za-z]{3} [A-Za-z]{3} (?: [1-9]|[12]\d|3[01]) \d{2}:\d{2}:\d{2} \d{4}$/.test(text);
  const date = Date.parse(asctimeForm ? `${text} GMT` : text);
  if (Number.isNaN(date)) return undefined;
  const parsed = new Date(date);
  const standard = parsed.toUTCString();
  const [weekday, day, month, year, time] = standard.split(" ");
  const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const obsolete = `${weekdays[parsed.getUTCDay()]}, ${day}-${month}-${year!.slice(-2)} ${time} GMT`;
  const asctime = `${weekday!.slice(0, 3)} ${month} ${String(Number(day)).padStart(2, " ")} ${time} ${year}`;
  if (![standard, obsolete, asctime].includes(text)) return undefined;
  return Math.max(0, date - now);
}

function errorMessage(text: string): string | undefined {
  let body: unknown;
  try { body = JSON.parse(text); } catch { return undefined; }
  if (!body || typeof body !== "object") return undefined;
  const record = body as Record<string, unknown>;
  const detail = record.detail && typeof record.detail === "object" ? record.detail as Record<string, unknown> : {};
  const nested = [record.error, record.errors].flatMap((value) => Array.isArray(value) ? value : [])
    .flatMap((value: unknown) => value && typeof value === "object" && "message" in value ? [value.message] : []);
  const messages = [record.message, detail.display_message, detail.msg, ...nested, record.error, record.detail]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0 && !/[<>]/.test(value));
  return messages.length ? messages.join("; ") : undefined;
}
