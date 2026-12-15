import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { JobProgress } from "@/lib/videogen";

export interface CliIO {
  /** A file argument, relative to the folder the command was called from. */
  file: (name: string) => string;
  print: (data: unknown, human?: string) => void;
}

export function parseJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    throw new Error(`JSON no válido en ${label}. También puedes usar --input @archivo.json o --input -.`);
  }
}

export async function readInput(value: string, io: CliIO) {
  let text = value;
  if (value === "-") {
    process.stdin.setEncoding("utf8");
    text = "";
    for await (const chunk of process.stdin) text += chunk;
  } else if (value.startsWith("@")) {
    text = await readFile(io.file(value.slice(1)), "utf8");
  }
  return z.record(z.string(), z.unknown()).parse(parseJson(text, "--input"));
}

/** Render progress goes to stderr, so stdout keeps only the result. */
export function printProgress({ stage, progress }: JobProgress) {
  console.error(`${stage} ${progress}%`);
}

/**
 * Ctrl+C cancels the work in progress (renders stop, tools that listen give up). A second Ctrl+C quits at
 * once, for a step that does not listen.
 */
export async function cancellable<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const abort = new AbortController();
  const stop = () => {
    abort.abort();
    process.once("SIGINT", () => process.exit(130));
  };
  process.once("SIGINT", stop);
  try {
    return await run(abort.signal);
  } finally {
    process.off("SIGINT", stop);
  }
}

export function createIO(json: () => boolean): CliIO {
  return {
    file: name => path.resolve(name),
    print(data, human) {
      console.log(json() ? JSON.stringify(data) : human ?? JSON.stringify(data, null, 2));
    },
  };
}
