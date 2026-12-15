import { t as translate } from "@/lib/i18n";
import path from "node:path";
import { runtimeConfig } from "./runtime-config";

export { configureRuntime, runtimeConfig, type RuntimeConfig } from "./runtime-config";

const BINARY_FIELDS = { FFMPEG_PATH: "ffmpeg", FFPROBE_PATH: "ffprobe", VIDEOGEN_NODE_PATH: "node" } as const;

/** Desktop resources are supplied by the native launcher, never inferred from cwd. */
export function appResource(...segments: string[]): string {
  const root = runtimeConfig().resourcesDir ?? process.env.VIDEOGEN_APP_DIR;
  if (process.env.VIDEOGEN_DESKTOP === "1" && (!root || !path.isAbsolute(root))) {
    throw new Error(translate("The absolute resource route of VideoGen is missing."));
  }
  return path.join(/*turbopackIgnore: true*/ root ?? process.cwd(), ...segments);
}

export function runtimeBinary(key: keyof typeof BINARY_FIELDS, fallback: string): string {
  const configured = runtimeConfig()[BINARY_FIELDS[key]];
  if (configured) return configured;
  const value = process.env[key];
  if (process.env.VIDEOGEN_DESKTOP === "1" && (!value || !path.isAbsolute(value))) {
    throw new Error(translate("The packaging binary is missing: {0}.", key));
  }
  return value || fallback;
}

export function hyperframesCli(): string {
  const configured = runtimeConfig().hyperframesCli;
  if (configured) return configured;
  const value = process.env.VIDEOGEN_HYPERFRAMES_CLI;
  if (process.env.VIDEOGEN_DESKTOP === "1" && (!value || !path.isAbsolute(value))) {
    throw new Error(translate("The CLI packaging of HyperFrames is missing."));
  }
  return value || appResource("node_modules", "hyperframes", "bin", "hyperframes.mjs");
}

/** The studio's HyperFrames as a command line: the Node that runs it and the CLI's entry file, both absolute. */
export function hyperframesCommand(): { node: string; cli: string } {
  return { node: runtimeBinary("VIDEOGEN_NODE_PATH", process.execPath), cli: path.resolve(/*turbopackIgnore: true*/ hyperframesCli()) };
}
