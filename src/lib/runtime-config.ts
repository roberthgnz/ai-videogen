import path from "node:path";

/**
 * Where the engine finds its data and its tools. A script or the CLI passes these to `new VideoGen()`.
 * The web app and the desktop launcher leave them out and keep using the environment: STORAGE_DIR,
 * VIDEOGEN_APP_DIR, FFMPEG_PATH, FFPROBE_PATH, VIDEOGEN_NODE_PATH and VIDEOGEN_HYPERFRAMES_CLI.
 */
export interface RuntimeConfig {
  /** Projects, database, caches and exports. A relative path resolves from the current folder. */
  storageDir?: string;
  /** The engine's own files: drizzle/, public/fonts/, agent-skills/ and node_modules (gsap, hyperframes). */
  resourcesDir?: string;
  /** FFmpeg executable, as a path or a name on PATH. */
  ffmpeg?: string;
  /** FFprobe executable, as a path or a name on PATH. */
  ffprobe?: string;
  /** Node that runs HyperFrames and the other helper scripts. */
  node?: string;
  /** Entry file of the HyperFrames CLI. */
  hyperframesCli?: string;
}

// Kept on globalThis: Next.js dev can load this module twice, and both copies must agree.
const state = globalThis as typeof globalThis & { __videogenRuntime?: RuntimeConfig; __videogenRuntimeRevision?: number };

/** Sets the given fields; the others keep their value. Call it before the first project is opened. */
export function configureRuntime(config: RuntimeConfig): void {
  const next: RuntimeConfig = { ...state.__videogenRuntime };
  for (const [key, value] of Object.entries(config) as [keyof RuntimeConfig, string | undefined][]) {
    if (value === undefined) continue;
    if (!value.trim()) throw new Error(`${key} cannot be empty.`);
    next[key] = key === "storageDir" || key === "resourcesDir" || key === "hyperframesCli" ? path.resolve(value) : value;
  }
  state.__videogenRuntime = next;
  state.__videogenRuntimeRevision = (state.__videogenRuntimeRevision ?? 0) + 1;
}

export function runtimeConfig(): Readonly<RuntimeConfig> {
  return state.__videogenRuntime ?? {};
}

/** Changes on every configureRuntime call, so caches built from the old folders know to reload. */
export function runtimeRevision(): number {
  return state.__videogenRuntimeRevision ?? 0;
}
