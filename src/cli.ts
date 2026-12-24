import { AxiError, runAxiCli } from "axi-sdk-js";
import { DESCRIPTION, help } from "./catalogue.js";
import { encode } from "@toon-format/toon";
import { credentialStore, type CredentialContext } from "./profiles.js";
import { localCommand } from "./local-commands.js";
import { inventoryCommand } from "./inventory.js";
import { exposureCommand, homeIdentity, type TransportFactory } from "./exposure.js";
import { TransportError } from "./transport.js";
import { attackCommand } from "./attack.js";
import { attackExportCommand } from "./attack-export.js";
import { inventoryExportCommand, type WriteCoordinatorFactory } from "./inventory-export.js";
import { rawCommand } from "./raw.js";
import { createWriteCoordinator } from "./writes.js";
import { platformTagCommand } from "./platform-tag.js";
import { responseCommand } from "./response.js";
import { setupHooks } from "./setup.js";
import { SHOW_SECRETS_HINT } from "./redact.js";

export async function main(argv = process.argv.slice(2), options: { credentials?: CredentialContext; stdout?: { write: (chunk: string) => unknown }; rawOutput?: (chunk: Uint8Array) => void | Promise<void>; stderr?: { write: (chunk: string) => unknown }; transportFactory?: TransportFactory; writeCoordinatorFactory?: WriteCoordinatorFactory } = {}): Promise<void> {
  const store = credentialStore(options.credentials);
  let rawStream = false;
  let rawStreamError = false;
  let abortedStdout = false;
  // One notice names the setting when output holds a value hidden only because showSecrets is off.
  const withNotice = (result: Record<string, unknown>): Record<string, unknown> => {
    const { value, hidden } = store.redactor.finish(result);
    const output = value as Record<string, unknown>;
    if (!hidden) return output;
    const help = Array.isArray(output.help) ? output.help : output.help === undefined ? [] : [output.help];
    return { ...output, help: [...help, SHOW_SECRETS_HINT] };
  };
  await runAxiCli({
    description: DESCRIPTION,
    argv: ["scaffold"],
    topLevelHelp: "",
    home: async () => withNotice(store.redactor.payload(await exposureCommand([], store, options.transportFactory)) as Record<string, unknown>),
    stdout: { write: (chunk) => rawStreamError ? (options.stderr ?? process.stderr).write(store.redactor.text(chunk))
      : rawStream ? undefined : (options.stdout ?? process.stdout).write(store.redactor.text(chunk)) },
    formatError: (error) => (rawStreamError = rawStream, {
      output: `${encode(withNotice(store.redactor.value({
        ...((!argv.length || argv[0] === "home" || argv[0]?.startsWith("--") && argv[0] !== "--help")
          && !(error instanceof AxiError && error.code === "VALIDATION_ERROR") ? homeIdentity() : {}),
        ...(error instanceof TransportError ? error.toJSON() : error instanceof AxiError ? { error: { code: error.code, message: error.message }, help: error.suggestions }
          : { error: { code: "CONFIG_INVALID", message: "Command could not complete" } }),
      }) as Record<string, unknown>))}\n`,
      exitCode: error instanceof AxiError && error.code === "VALIDATION_ERROR" ? 2 : 1,
    }),
    commands: {
      scaffold: async () => withNotice(await run()),
    },
  });
  if (abortedStdout) process.stderr.write("", () => process.exit(process.exitCode));

  async function run(): Promise<Record<string, unknown>> {
    if (argv[0] === "setup") return setupHooks(argv);
    if (argv[0] === "tag" && !["list", "properties"].includes(argv[1] ?? "")) return store.redactor.payload(await platformTagCommand(argv, store, options.transportFactory,
      options.writeCoordinatorFactory ?? ((flags) => createWriteCoordinator(flags, options.credentials, store.redactor)))) as Record<string, unknown>;
    if (argv[0] === "raw") return store.redactor.payload(await rawCommand(argv, store, options.transportFactory, (chunk, contentType, signal) => {
        if (!rawStream) (options.stderr ?? process.stderr).write(`Content-Type: ${contentType ?? "application/octet-stream"}\n`);
        rawStream = true;
        return (options.rawOutput ?? ((bytes) => new Promise<void>((resolve, reject) => {
          const onError = (error: Error) => reject(error);
          const onAbort = () => { abortedStdout = true; process.stdout.destroy(); };
          process.stdout.once("error", onError);
          signal.addEventListener("abort", onAbort, { once: true });
          if (signal.aborted) onAbort();
          process.stdout.write(bytes, (error) => {
            signal.removeEventListener("abort", onAbort);
            if (error) reject(error);
            else { process.stdout.off("error", onError); resolve(); }
          });
        })))(chunk);
      }, (line) => (options.stderr ?? process.stderr).write(`${line}\n`))) as Record<string, unknown>;
    if (["initiative", "combination"].includes(argv[0] ?? "")) {
      const result = await responseCommand(argv, store, options.transportFactory,
        options.writeCoordinatorFactory ?? ((flags) => createWriteCoordinator(flags, options.credentials, store.redactor)));
      if (result.error) process.exitCode = 1;
      return store.redactor.payload(result) as Record<string, unknown>;
    }
    if (argv[0] === "export") {
      const result = await (["attack-path", "attack-technique", "mitre-heatmap", "attack"].includes(argv[1] ?? "") ? attackExportCommand : inventoryExportCommand)(argv, store, options.transportFactory,
        options.writeCoordinatorFactory ?? ((flags) => createWriteCoordinator(flags, options.credentials, store.redactor)));
      if (result.error) process.exitCode = 1;
      return store.redactor.payload(result) as Record<string, unknown>;
    }
    if (["attack-path", "attack-technique", "connector"].includes(argv[0] ?? "")) {
      const result = await attackCommand(argv, store, options.transportFactory);
      if (result.error) process.exitCode = 1;
      return store.redactor.value(result) as Record<string, unknown>;
    }
    if (["asset", "finding", "software"].includes(argv[0] ?? "")) {
      const result = await inventoryCommand(argv, store, options.transportFactory);
      if (result.error) process.exitCode = 1;
      return store.redactor.value(result) as Record<string, unknown>;
    }
    if (["auth", "profile", "config"].includes(argv[0] ?? "")) return store.redactor.value(localCommand(argv, store)) as Record<string, unknown>;
    return argv.length === 1 && argv[0] === "--help" ? help() : store.redactor.payload(await exposureCommand(argv, store, options.transportFactory)) as Record<string, unknown>;
  }
}
