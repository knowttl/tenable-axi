import { AxiError } from "axi-sdk-js";
import { z } from "zod";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, win32 } from "node:path";
import { privateFiles, toolDirectory, type PrivateFileOptions } from "./private-file.js";
import { SecretRedactor } from "./redact.js";

export const ORIGIN = "https://cloud.tenable.com";
const profileName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
export type CredentialContext = PrivateFileOptions & { env?: NodeJS.ProcessEnv; home?: string };

function schemas(platform: NodeJS.Platform) {
  const secretRef = z.union([
    z.strictObject({ env: envName }),
    z.strictObject({ file: z.string().refine((path) => platform === "win32" ? /^[A-Za-z]:[\\/]/.test(path) : isAbsolute(path)) }),
  ]);
  const profile = z.strictObject({
    origin: z.literal(ORIGIN).default(ORIGIN),
    accessKey: secretRef.default({ env: "TENABLE_AXI_ACCESS_KEY" }),
    secretKey: secretRef.default({ env: "TENABLE_AXI_SECRET_KEY" }),
    writes: z.strictObject({ allowWrites: z.boolean().optional(), operations: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/)).optional() }).optional(),
    showSecrets: z.boolean().optional(),
  });
  return z.strictObject({ version: z.literal(1), defaultProfile: profileName.optional(), profiles: z.record(profileName, profile) })
    .refine((config) => config.defaultProfile === undefined || Object.hasOwn(config.profiles, config.defaultProfile));
}
export type Profile = z.infer<ReturnType<typeof schemas>>["profiles"][string];
export type SelectedProfile = Profile & { name: string; source: "flag" | "env" | "env-profile" | "config-default" | "sole" };

export const READ_ONLY_ENV = "TENABLE_AXI_READ_ONLY";
export const HOSTED_ENV = "TENABLE_AXI_HOSTED";
export const SHOW_SECRETS_ENV = "TENABLE_AXI_SHOW_SECRETS";

export function envBoolean(name: string, env: NodeJS.ProcessEnv): boolean {
  const value = env[name]?.toLowerCase();
  if (value === undefined || value === "0" || value === "false") return false;
  if (value === "1" || value === "true") return true;
  throw new AxiError(`${name} must be 1, true, 0 or false`, "CONFIG_INVALID", [`Unset ${name} or set it to true or false`]);
}

// A host such as artium-axi marks its runs with TENABLE_AXI_HOSTED or by
// binding the credential revision. Hosted runs keep the closed defaults.
export function hostedRun(env: NodeJS.ProcessEnv): boolean {
  return envBoolean(HOSTED_ENV, env) || env.TENABLE_AXI_CREDENTIAL_REVISION !== undefined;
}

// `allowWrites` is the on/off choice, and `writes` also needs a nonempty operation list when one is set.
export type Access = Readonly<{ hosted: boolean; allowWrites: boolean; writes: boolean; operations?: readonly string[]; rawWrites: boolean; showSecrets: boolean; withholdRefusal: boolean }>;

// Without a setting the Tenable key's own role decides what may be read and
// written. A present setting only restricts, and TENABLE_AXI_READ_ONLY wins.
export function profileAccess(profile: SelectedProfile, env: NodeJS.ProcessEnv): Access {
  const hosted = hostedRun(env), forced = envBoolean(READ_ONLY_ENV, env), writes = profile.writes ?? {};
  const closed = hosted && profile.source === "env-profile";
  const operations = writes.operations ?? (hosted ? [] : undefined);
  const allowWrites = !forced && !closed && (writes.allowWrites ?? !hosted);
  return Object.freeze({ hosted, allowWrites, operations: operations && Object.freeze([...operations]),
    writes: allowWrites && (operations === undefined || operations.length > 0),
    rawWrites: !forced && !closed && (hosted || writes.allowWrites !== false),
    showSecrets: secretsShown(profile, env),
    // A hosted run without the setting never printed Tenable's reason for a refused write.
    withholdRefusal: hosted && profile.showSecrets === undefined });
}

export function secretsShown(profile: SelectedProfile, env: NodeJS.ProcessEnv): boolean {
  return !(hostedRun(env) && profile.source === "env-profile") && profile.showSecrets === true;
}

export function credentialStore(options: CredentialContext = {}, redactor = new SecretRedactor()) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  const files = privateFiles(options);
  const invalid = (message: string): never => { throw new AxiError(message, "CONFIG_INVALID", [
    "Use version: 1, named profiles, exact origin https://cloud.tenable.com and accessKey/secretKey SecretRefs; run tenable-axi auth status --help",
  ]); };
  for (const name of ["TENABLE_AXI_ACCESS_KEY", "TENABLE_AXI_SECRET_KEY"]) redactor.addCredential(env[name]);
  function configPath(explicit?: string): string {
    const selected = explicit ?? env.TENABLE_AXI_CONFIG;
    if (selected !== undefined && !selected.trim()) invalid("Config path must not be blank");
    if (selected !== undefined) return resolve(selected);
    return (platform === "win32" ? win32.join : join)(toolDirectory("config", env, platform, home), "config.json");
  }
  function readOnly(): boolean {
    try { return envBoolean(READ_ONLY_ENV, env); } catch { return invalid("Read-only override must be 1, true, 0 or false"); }
  }
  function credentialBinding(): { id: string; revision: number } | undefined {
    const value = env.TENABLE_AXI_CREDENTIAL_REVISION;
    if (value === undefined) return undefined;
    const match = /^([^:\s]{1,128}):([1-9][0-9]{0,14})$/.exec(value);
    if (!match) return invalid("Credential revision must be <credential-id>:<revision> with a positive integer revision");
    return { id: match[1]!, revision: Number(match[2]) };
  }
  function load(explicit?: string, verifyAcl = false) {
    const path = configPath(explicit);
    let raw: unknown;
    try { raw = JSON.parse(files.read(path, false, verifyAcl)); } catch (error) {
      if (error instanceof AxiError) throw error;
      if (explicit === undefined && env.TENABLE_AXI_CONFIG === undefined && (error as NodeJS.ErrnoException).code === "ENOENT") {
        return { path, config: { version: 1 as const, profiles: {} as Record<string, Profile>, defaultProfile: undefined as string | undefined } };
      }
      return invalid("Cannot read profile configuration as JSON; check its path and syntax");
    }
    // Register known secrets before validation so malformed metadata cannot echo them.
    if (raw && typeof raw === "object" && "profiles" in raw && raw.profiles && typeof raw.profiles === "object") {
      for (const profile of Object.values(raw.profiles)) {
        if (!profile || typeof profile !== "object") continue;
        for (const field of ["accessKey", "secretKey"]) {
          if (!(field in profile)) continue;
          const ref = profile[field];
          if (typeof ref === "string") redactor.addCredential(ref);
          if (ref && typeof ref === "object" && "env" in ref && typeof ref.env === "string") redactor.addCredential(env[ref.env]);
        }
      }
    }
    const parsed = schemas(platform).safeParse(raw);
    if (!parsed.success) return invalid("Invalid configuration: check profile names, defaultProfile, unknown fields and accessKey/secretKey SecretRefs");
    return { path, config: parsed.data };
  }
  function select(config: ReturnType<typeof load>["config"], flag?: string): SelectedProfile {
    const profile = selectProfile(config, flag);
    redactor.showSecrets = secretsShown(profile, env);
    return profile;
  }
  function selectProfile(config: ReturnType<typeof load>["config"], flag?: string): SelectedProfile {
    // The switch applies only to an environment profile, but a mistyped value fails closed everywhere.
    envBoolean(SHOW_SECRETS_ENV, env);
    const selected = flag ?? env.TENABLE_AXI_PROFILE;
    if (selected !== undefined && !profileName.safeParse(selected).success) invalid("Invalid selected profile name");
    if (selected === undefined && ["TENABLE_AXI_ACCESS_KEY", "TENABLE_AXI_SECRET_KEY", "TENABLE_AXI_ORIGIN"].some((name) => env[name] !== undefined)) {
      if (!env.TENABLE_AXI_ACCESS_KEY?.trim() || !env.TENABLE_AXI_SECRET_KEY?.trim() || (env.TENABLE_AXI_ORIGIN !== undefined && env.TENABLE_AXI_ORIGIN !== ORIGIN)) {
        return invalid("Incomplete or invalid env profile; set both credential sources and use the allowed origin");
      }
      return { origin: ORIGIN, accessKey: { env: "TENABLE_AXI_ACCESS_KEY" }, secretKey: { env: "TENABLE_AXI_SECRET_KEY" },
        ...(env[SHOW_SECRETS_ENV] === undefined ? {} : { showSecrets: envBoolean(SHOW_SECRETS_ENV, env) }), name: "env", source: "env-profile" };
    }
    const names = Object.keys(config.profiles);
    const name = selected ?? config.defaultProfile ?? (names.length === 1 ? names[0] : undefined);
    if (name === undefined) throw new AxiError(names.length ? "Select one of the configured profiles" : "No profiles are configured",
      names.length ? "PROFILE_AMBIGUOUS" : "PROFILE_REQUIRED", ["Pass --profile <name> or configure defaultProfile; run tenable-axi config path"]);
    if (!Object.hasOwn(config.profiles, name)) throw new AxiError("Selected profile is not configured", "PROFILE_NOT_FOUND", ["Run tenable-axi profile list"]);
    return { ...config.profiles[name]!, name, source: flag !== undefined ? "flag" : env.TENABLE_AXI_PROFILE !== undefined ? "env" : config.defaultProfile !== undefined ? "config-default" : "sole" };
  }
  function credentials(profile: SelectedProfile, verifyAcl = false) {
    const values = {} as Record<"accessKey" | "secretKey", string>;
    for (const field of ["accessKey", "secretKey"] as const) {
      const ref = profile[field];
      let value: string | undefined;
      try { value = "env" in ref ? env[ref.env] : files.read(ref.file, true, verifyAcl).replace(/^\uFEFF/, "").trimEnd(); } catch (error) {
        if (error instanceof AxiError) throw error;
        throw new AxiError(`Cannot read ${field} SecretRef file`, "AUTH_REQUIRED", ["Check the SecretRef file exists and is readable"]);
      }
      redactor.addCredential(value);
      if (!value?.trim()) throw new AxiError(`${field} is required`, "AUTH_REQUIRED", ["Set the selected accessKey and secretKey SecretRef sources; run tenable-axi auth status --help"]);
      if (/[;=\s\p{Cc}]/u.test(value)) invalid(`${field} contains a header delimiter or control character`);
      values[field] = value;
    }
    // Mirror the sink's exact header spacing for redaction only; never send it here.
    redactor.addCredential(`accessKey=${values.accessKey}; secretKey=${values.secretKey}`);
    return values;
  }
  function status(explicit?: string, flag?: string) {
    const forced = readOnly();
    const loaded = load(explicit, true);
    const profile = select(loaded.config, flag);
    credentials(profile, true);
    return { profile: profile.name, source: profile.source, origin: profile.origin,
      // Report only the SecretRef kind: env variable names and secret file paths must not leak into status output.
      accessKey: "env" in profile.accessKey ? "env" : "file", secretKey: "env" in profile.secretKey ? "env" : "file",
      readOnly: forced || !profileAccess(profile, env).writes };
  }
  function list(explicit?: string) {
    readOnly();
    const loaded = load(explicit);
    return { profiles: Object.entries(loaded.config.profiles).map(([name, profile]) => ({ name, origin: profile.origin, default: name === loaded.config.defaultProfile })),
      count: Object.keys(loaded.config.profiles).length, config: loaded.path };
  }
  return { configPath, statePath: () => toolDirectory("state", env, platform, home), readOnly, credentialBinding, load, select, credentials, status, list, redactor,
    access: (profile: SelectedProfile) => profileAccess(profile, env), hosted: () => hostedRun(env) };
}
