#!/usr/bin/env node
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";

import { LabServer, defaultScriptsDir } from "./server.js";

const USAGE = `Usage: bufferless-lab [options]

Starts the local pacing proxy on 127.0.0.1.

Options:
  --media-dir <dir>    Packaged media to serve (or BUFFERLESS_MEDIA_DIR)
  --upstream <url>     Local origin to proxy instead, e.g. http://127.0.0.1:4173
  --static-dir <dir>   Player build served unpaced under /__lab/static/
  --scripts-dir <dir>  Directory of script JSON files (default: lab/scripts)
  --script <name>      Script selected at startup
  --seed <n>           Seed for the selected script (default: the script's default_seed)
  --port <n>           Port to listen on (default: 8787, 0 picks a free port)
  --log <file>         Write run and request records as JSON lines
  --list-scripts       Print the available scripts and exit
  --help               Show this message

The trace clock starts on POST /__lab/run/start. Before that, media is served unpaced.
`;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      "media-dir": { type: "string" },
      upstream: { type: "string" },
      "static-dir": { type: "string" },
      "scripts-dir": { type: "string" },
      script: { type: "string" },
      seed: { type: "string" },
      port: { type: "string" },
      log: { type: "string" },
      "list-scripts": { type: "boolean" },
      help: { type: "boolean" },
    },
  });

  if (values.help) {
    process.stdout.write(USAGE);
    return;
  }

  const scriptsDir = values["scripts-dir"] ?? defaultScriptsDir();

  if (values["list-scripts"]) {
    const probe = await LabServer.create({
      mediaDir:
        values["media-dir"] ?? process.env.BUFFERLESS_MEDIA_DIR ?? process.cwd(),
      scriptsDir,
    });
    for (const script of probe.listScripts()) {
      process.stdout.write(
        `${script.name}\t${script.version}\tseed ${script.default_seed}\t${script.description}\n`,
      );
    }
    return;
  }

  const mediaDir = values["media-dir"] ?? process.env.BUFFERLESS_MEDIA_DIR;
  if (!mediaDir && !values.upstream) {
    process.stderr.write(
      "Set --media-dir, BUFFERLESS_MEDIA_DIR, or --upstream.\n\n" + USAGE,
    );
    process.exitCode = 2;
    return;
  }

  const port = values.port === undefined ? 8787 : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`--port must be an integer from 0 to 65535, got "${values.port}"`);
  }
  const seed = values.seed === undefined ? undefined : Number(values.seed);
  if (seed !== undefined && (!Number.isInteger(seed) || seed < 0)) {
    throw new Error(`--seed must be a non-negative integer, got "${values.seed}"`);
  }

  if (values.log) {
    await mkdir(path.dirname(path.resolve(values.log)), { recursive: true });
  }

  const server = await LabServer.create({
    ...(mediaDir && !values.upstream ? { mediaDir: path.resolve(mediaDir) } : {}),
    ...(values.upstream ? { upstream: values.upstream } : {}),
    ...(values["static-dir"] ? { staticDir: path.resolve(values["static-dir"]) } : {}),
    scriptsDir,
    ...(values.script ? { script: values.script } : {}),
    ...(seed !== undefined ? { seed } : {}),
    ...(values.log ? { logPath: path.resolve(values.log) } : {}),
  });
  const bound = await server.listen(port);
  const status = server.status();
  process.stdout.write(
    `Pacing proxy listening on http://127.0.0.1:${bound}` +
      (status.script
        ? ` (script ${status.script} ${status.version}, seed ${status.seed}, not started)`
        : "") +
      "\n",
  );

  const shutdown = () => {
    void server.close().then(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error: unknown) => {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exitCode = 1;
});
