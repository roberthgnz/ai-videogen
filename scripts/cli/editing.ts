import { readFile } from "node:fs/promises";
import type { Command } from "commander";
import { z } from "zod";
import {
  EDIT_PASSES, PASS_MODES, moveItem, placedItems, removeItems, splitClip, trimItem,
  type EditDocument, type VideoGen,
} from "@/lib/videogen";
import { readInput, type CliIO } from "./io";

const seconds = z.coerce.number().min(0).max(7200);

function item(doc: EditDocument, id: string) {
  const found = placedItems(doc).find(i => i.id === id);
  if (!found) throw new Error(`No existe el elemento ${id} en la línea de tiempo.`);
  return found;
}

export function editingCommands(program: Command, io: CliIO, editor: VideoGen) {
  function saved(doc: EditDocument) {
    io.print({
      revision: doc.revision, duration: doc.duration,
      items: placedItems(doc).map(({ id, kind, label, track, start, duration }) => ({ id, kind, label, track, start, duration })),
    });
  }

  program.command("projects").description("Listar proyectos y revisiones")
    .action(() => {
      const rows = editor.projects();
      io.print(rows, rows.map(p => `${p.id}  ${p.format}  r${p.revision}  ${p.title}`).join("\n") || "No hay proyectos.");
    });

  program.command("create <title>").description("Crear un proyecto y devolver su ID")
    .option("--format <format>", "vertical u horizontal", "vertical")
    .action((title, options) => {
      const { id } = editor.createProject({ title, format: options.format });
      const { title: name, format } = editor.project(id).info();
      io.print({ id, title: name, format }, id);
    });

  program.command("show <project>").description("Ver proyecto, escenas, archivos, montaje y exportaciones")
    .action(id => io.print(editor.project(id).info()));

  program.command("settings <project>").description("Consultar ajustes o modificar los campos indicados")
    .option("--input <json>", "JSON, @archivo.json o - para stdin")
    .action(async (id, options) => {
      const project = editor.project(id);
      io.print(options.input === undefined ? project.settings() : project.updateSettings(await readInput(options.input, io)));
    });

  program.command("voices").description("Listar voces del proveedor configurado")
    .action(async () => io.print(await editor.voices()));
  program.command("library").description("Listar los archivos de la biblioteca global")
    .action(() => io.print(editor.library()));
  program.command("add-asset <project> <asset>").description("Importar desde la biblioteca global")
    .option("--place", "Colocar en la línea de tiempo")
    .action((id, asset, options) => io.print(editor.project(id).importFromLibrary(asset, { place: options.place })));
  program.command("detach <project> <asset>").description("Desvincular un archivo sin uso y conservarlo en la biblioteca")
    .action((id, assetId) => saved(editor.project(id).detach(assetId)));

  program.command("import <project> <files...>").description("Importar archivos locales en orden")
    .option("--place", "Colocar en la línea de tiempo")
    .option("--reference", "Usar como referencia de estilo o guion")
    .action(async (id, files: string[], options) => {
      if (options.place && options.reference) throw new Error("Elige --place o --reference.");
      io.print(await editor.project(id).import(files.map(io.file), { place: options.place, reference: options.reference }));
    });

  program.command("timeline <project>").description("Obtener el documento de edición con sus IDs y revisión")
    .action(id => io.print(editor.project(id).timeline()));

  program.command("save-timeline <project>").description("Guardar un documento completo de timeline con control de revisión")
    .requiredOption("--input <json>", "JSON, @archivo.json o - para stdin")
    .action(async (id, options) => saved(editor.project(id).saveTimeline(await readInput(options.input, io))));

  program.command("place <project> <asset>").description("Añadir un archivo del proyecto a la línea de tiempo")
    .action((id, assetId) => saved(editor.project(id).place(assetId)));

  program.command("subtitles <project> <file>").description("Añadir subtítulos SRT o VTT")
    .option("--replace", "Sustituir los subtítulos existentes")
    .action(async (id, file, options) => {
      const project = editor.project(id);
      saved(project.addSubtitles(await readFile(io.file(file), "utf8"), { replace: options.replace }));
    });

  program.command("split <project> <clip> <time>").description("Dividir en el segundo indicado del montaje")
    .action((id, clipId, time) => saved(editor.project(id).edit(doc => {
      const clip = item(doc, clipId).clip;
      if (!clip) throw new Error("Elige un clip de vídeo, imagen o audio.");
      const parts = splitClip(clip, seconds.parse(time));
      if (parts.length !== 2) throw new Error("El corte debe dejar al menos 0,04 s a cada lado.");
      return { ...doc, clips: doc.clips.flatMap(c => c.id === clipId ? parts : [c]) };
    })));

  program.command("move <project> <item> <time>").description("Mover un clip, texto o subtítulo al segundo indicado")
    .option("--track <number>", "Pista de destino (0 a 49)")
    .option("--push", "Desplazar los elementos siguientes")
    .option("--magnetic", "Cerrar huecos de la pista principal")
    .action((id, itemId, time, options) => saved(editor.project(id).edit(doc => {
      const current = item(doc, itemId);
      const track = z.coerce.number().int().min(0).max(49).parse(options.track ?? current.track);
      const start = seconds.parse(time);
      return moveItem(doc, itemId, { start, at: start, track, push: options.push }, !!options.magnetic);
    })));

  program.command("trim <project> <item> <edge>").description("Desplazar el borde in u out en segundos")
    .requiredOption("--delta <seconds>", "Cambio con signo, p. ej. --delta -0.5")
    .option("--magnetic", "Cerrar huecos de la pista principal")
    .action((id, itemId, edge, options) => saved(editor.project(id).edit(doc => {
      item(doc, itemId);
      return trimItem(doc, itemId, z.enum(["in", "out"]).parse(edge), z.coerce.number().parse(options.delta), !!options.magnetic);
    })));

  program.command("remove <project> <items...>").description("Retirar elementos del montaje y conservar sus archivos")
    .option("--magnetic", "Cerrar huecos de la pista principal")
    .action((id, ids: string[], options) => saved(editor.project(id).edit(doc => {
      const existing = new Set([...doc.clips, ...doc.overlays].map(i => i.id));
      for (const key of ids) if (!existing.has(key)) throw new Error(`Elemento desconocido: ${key}`);
      return removeItems(doc, ids, !!options.magnetic);
    })));

  program.command("versions <project>").description("Listar versiones guardadas e identificadores")
    .action(id => io.print(editor.project(id).versions()));
  program.command("approve <project> <pass>").description("Aprobar personalmente hasta la fase indicada y guardar versión")
    .action((id, pass) => io.print(editor.project(id).approve(z.enum(EDIT_PASSES).parse(pass))));
  program.command("passes <project>").description("Consultar fases de edición o cambiar de modo")
    .option("--mode <mode>", "guided o fast")
    .action((id, options) => {
      const project = editor.project(id);
      io.print(options.mode ? project.setPassMode(z.enum(PASS_MODES).parse(options.mode)) : project.passes());
    });
  program.command("styles").description("Listar perfiles de estilo")
    .action(() => io.print(editor.styles()));
  program.command("style <project> <profile>").description("Asignar un perfil de estilo o quitarlo con none")
    .action((id, profile) => io.print(editor.project(id).setStyle(profile === "none" ? null : profile)));
}
