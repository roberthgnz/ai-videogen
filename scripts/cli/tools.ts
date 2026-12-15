import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Option, type Command } from "commander";
import type { Project, VideoGen } from "@/lib/videogen";
import { cancellable, parseJson, printProgress, readInput, type CliIO } from "./io";

interface Field {
  type?: string;
  description?: string;
  enum?: string[];
  default?: unknown;
}

const dashed = (key: string) => key.replaceAll("_", "-").replace(/[A-Z]/g, c => "-" + c.toLowerCase());

function fieldValue(raw: string, field: Field, flag: string) {
  switch (field.type) {
    case "string": return raw;
    case "boolean":
      if (raw === "true" || raw === "false") return raw === "true";
      throw new Error(`${flag} acepta true o false.`);
    case "number":
    case "integer":
      if (raw.trim() && Number.isFinite(Number(raw))) return Number(raw);
      throw new Error(`${flag} requiere un número.`);
    case "object":
    case "array": return parseJson(raw, flag);
    default:
      // Unions can include strings and structured alternatives.
      try { return JSON.parse(raw); } catch { return raw; }
  }
}

async function saveImages(project: Project, images: string[], directory?: string) {
  if (!images.length) return [];
  const dir = directory ?? path.join(project.folder(), "cli-previews");
  await mkdir(dir, { recursive: true });
  const prefix = randomUUID();
  return Promise.all(images.map(async (jpeg, i) => {
    const file = path.join(dir, `${prefix}-${i + 1}.jpg`);
    await writeFile(file, Buffer.from(jpeg, "base64"), { flag: "wx" });
    return file;
  }));
}

export function toolCommands(program: Command, io: CliIO, editor: VideoGen) {
  const specs = editor.tools();
  program.command("tools [name]").description("Listar herramientas o consultar su esquema JSON completo")
    .action((name?: string) => {
      if (!name) {
        io.print(specs, specs.map(s => s.name).join("\n"));
        return;
      }
      const spec = specs.find(s => s.name === name || dashed(s.name) === name);
      if (!spec) throw new Error(`Herramienta desconocida: ${name}`);
      io.print(spec);
    });

  for (const spec of specs) {
    const { name, description, inputSchema } = spec;
    const cmd = program.command(`${dashed(name)} <project>`)
      .summary(description.length > 90 ? description.slice(0, 87) + "…" : description)
      .description(description)
      .option("--input <json>", "Objeto JSON, @archivo.json o - para stdin")
      .option("--images-dir <dir>", "Carpeta para las previsualizaciones JPEG");
    if (cmd.name() !== name) cmd.alias(name);
    const fields = (inputSchema.properties ?? {}) as Record<string, Field>;
    const required = new Set(inputSchema.required as string[] | undefined);
    const keys = new Map<string, string>();
    for (const [key, field] of Object.entries(fields)) {
      const flag = "--" + dashed(key);
      const type = field.enum?.join("|") ?? field.type ?? "json";
      const help = [
        required.has(key) ? "Obligatorio." : "",
        field.description,
        field.default !== undefined ? `Por defecto ${JSON.stringify(field.default)}` : "",
      ].filter(Boolean).join(" ");
      const option = new Option(`${flag} <${type}>`, help)
        .argParser(value => fieldValue(value, field, flag));
      keys.set(option.attributeName(), key);
      cmd.addOption(option);
    }

    cmd.action(async (id, opts) => {
      const project = editor.project(id);
      const input: Record<string, unknown> = opts.input === undefined ? {} : await readInput(opts.input, io);
      for (const key of Object.keys(input)) {
        if (!Object.hasOwn(fields, key)) throw new Error(`Campo desconocido para ${name}: ${key}`);
      }
      for (const [attr, key] of keys) {
        if (!Object.hasOwn(opts, attr)) continue;
        if (Object.hasOwn(input, key)) throw new Error(`El parámetro ${key} aparece dos veces.`);
        input[key] = opts[attr];
      }

      const out = await cancellable(signal => project.runTool(name, input, { signal, onProgress: printProgress }));
      const images = await saveImages(project, out.images, opts.imagesDir && io.file(opts.imagesDir));
      const message = out.videos.length ? "Render completado." : out.audio.length ? `Voz generada para ${out.audio.length} escenas.` : out.message;
      const data = { tool: name, projectId: id, revision: out.revision, message, videos: out.videos, audio: out.audio, images, suggestions: out.suggestions };
      io.print(data, [message, ...out.videos.map(v => v.path), ...images, ...out.suggestions.map(s => JSON.stringify(s))].join("\n"));
    });
  }
}
