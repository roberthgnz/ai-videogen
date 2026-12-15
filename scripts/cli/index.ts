import path from "node:path";
import { Command, CommanderError } from "commander";
import { z } from "zod";
import { EXPORT_QUALITIES, VIDEO_FORMATS, VideoGen } from "@/lib/videogen";
import { editingCommands } from "./editing";
import { assistantCommands } from "./assistant";
import { toolCommands } from "./tools";
import { cancellable, createIO, printProgress } from "./io";

/** `root` is the checkout: its resources, and its storage unless STORAGE_DIR says otherwise. */
export async function main(root: string) {
  const program = new Command()
    .name("videogen")
    .description("Editor local de VideoGen. Los tiempos se indican en segundos.")
    .option("--json", "Salida JSON compacta para scripts")
    .exitOverride()
    .addHelpText("after", "\nEjemplos:\n  videogen projects\n  videogen import ID clip.mp4 --place\n  videogen place-text ID --text Hola --duration 3\n  videogen tools apply_edit_notes\n  videogen export ID --quality draft");
  const json = () => !!program.opts().json;
  const io = createIO(json);
  program.configureOutput({ writeErr: text => { if (!json()) process.stderr.write(text); } });

  try {
    const editor = new VideoGen({
      resourcesDir: root,
      storageDir: path.resolve(root, process.env.STORAGE_DIR?.trim() || "storage"),
    });
    editingCommands(program, io, editor);
    assistantCommands(program, io, editor);
    program.command("export <project>").description("Exportar a MP4 y esperar a que termine el render")
      .option("--quality <quality>", "draft, looks o delivery", "looks")
      .option("--format <format>", "vertical u horizontal")
      .option("--source <source>", "montage o script (automático si se omite)")
      .option("--output <path>", "Guardar otra copia .mp4 sin sobrescribir archivos")
      .action(async (id, opts) => {
        const project = editor.project(id);
        const video = await cancellable(signal => project.export(opts.output === undefined ? undefined : io.file(opts.output), {
          quality: z.enum(EXPORT_QUALITIES).parse(opts.quality),
          source: z.enum(["montage", "script"]).optional().parse(opts.source),
          format: z.enum(VIDEO_FORMATS).optional().parse(opts.format),
          onProgress: printProgress,
          signal,
        }));
        io.print(video, video.path);
      });
    toolCommands(program, io, editor);
    if (process.argv.length === 2) program.outputHelp();
    else await program.parseAsync(process.argv);
  } catch (error) {
    if (error instanceof CommanderError) {
      process.exitCode = error.exitCode;
      if (!error.exitCode || !json()) return;
    }
    const message = error instanceof z.ZodError
      ? error.issues.map(i => `${i.path.join(".") || "Entrada"}: ${i.message}`).join("\n")
      : error instanceof Error ? error.message : String(error);
    console.error(json() ? JSON.stringify({ error: message }) : `Error: ${message}`);
    process.exitCode = 1;
  }
}
