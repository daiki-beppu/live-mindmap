import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Console, Effect, Layer, Predicate, Result } from "effect";
import { CliError, Command } from "effect/cli";
import { BENCH_VERSION, reportFailure } from "../bench/entry.ts";

export const temporaryDirectory = Effect.acquireRelease(
  Effect.tryPromise(() => mkdtemp(join(tmpdir(), "live-mindmap-bench-"))),
  (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
);

export function consoleCapture() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const service: Console.Console = {
    ...console,
    log: (...args: unknown[]) => { stdout.push(args.map(String).join(" ") + "\n"); },
    error: (...args: unknown[]) => { stderr.push(args.map(String).join(" ") + "\n"); },
  };
  return { layer: Layer.mergeAll(NodeServices.layer, Layer.succeed(Console.Console, service)), stdout, stderr };
}

export function runCommand<Name extends string, Input, ContextInput, E, R>(
  command: Command.Command<Name, Input, ContextInput, E, R>,
  argv: string[],
  capture = consoleCapture(),
) {
  return Command.runWith(command, { version: "0.0.0" })(argv).pipe(
    Effect.provide(capture.layer),
    Effect.result,
    Effect.map((result) => ({ result, stdout: capture.stdout.join(""), stderr: capture.stderr.join("") })),
  );
}

export function runBenchCommand<Name extends string, Input, ContextInput, E, R>(
  command: Command.Command<Name, Input, ContextInput, E, R>,
  argv: string[],
  capture = consoleCapture(),
) {
  return Command.runWith(command, { version: BENCH_VERSION })(argv).pipe(
    Effect.tapCause(reportFailure),
    Effect.provide(capture.layer),
    Effect.result,
    Effect.map((result) => ({ code: Result.isSuccess(result) ? 0 : 1, result, stdout: capture.stdout.join(""), stderr: capture.stderr.join("") })),
  );
}

export function taggedFailure(result: Result.Result<unknown, unknown>): { _tag: string; [key: string]: unknown } | undefined {
  if (Result.isSuccess(result)) return undefined;
  const failure = result.failure;
  if (CliError.isCliError(failure)) return undefined;
  if (!Predicate.hasProperty(failure, "_tag") || !Predicate.isString(failure._tag)) return undefined;
  return failure as { _tag: string; [key: string]: unknown };
}

export function runScript(script: string, argv: string[]) {
  const path = join(import.meta.dirname, "../bench", script);
  return Effect.tryPromise(() => new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    execFile(process.execPath, [path, ...argv], { encoding: "utf8", timeout: 15_000, env: { ...process.env, NO_COLOR: "1" } }, (error, stdout, stderr) => {
      if (error) {
        if (error.killed || typeof error.code !== "number") {
          reject(error);
          return;
        }
        resolve({ code: error.code, stdout, stderr });
        return;
      }
      resolve({ code: 0, stdout, stderr });
    });
  }));
}
