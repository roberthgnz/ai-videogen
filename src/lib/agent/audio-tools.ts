import { t as translate } from "@/lib/i18n";
import { z } from "zod";
import { changeProjectVoice } from "@/lib/editing/change-voice";
import { createMusic, MUSIC_PROMPT_MAX } from "@/lib/editing/generated-music";
import { getProject } from "@/lib/projects";
import type { AgentTool } from "./tools";

/**
 * Sound in one call: another voice for the whole video (every scene and every narration on the timeline,
 * re-timed in place) and background music made with AI from a description. Both spend credit.
 */

const tool = <S extends z.ZodObject>(def: AgentTool<S>): AgentTool<S> => def;

const changeVoice = tool({
  name: "change_voice",
  description:
    "Cambia la voz que narra TODO el vídeo: la del proyecto, la de cada escena del guion y cada locución que ya está en la línea de tiempo, sin volver a montarla. Los cortes, subtítulos y retoques del usuario siguen a la voz nueva. Úsalo cuando el usuario pida otra voz (más grave, de mujer, otro acento…). Elige la voz con voice_id de la lista de voces del proveedor o con voice_name (se busca por nombre). Gasta crédito de voz.",
  schema: z.object({
    voice_id: z.string().max(100).optional().describe("Id of the voice in the provider's list"),
    voice_name: z.string().max(100).optional().describe("Name (or part of it) of the voice, when the id is not known"),
  }),
  label: (i) => translate("Change the voice to {0}", i.voice_name ?? i.voice_id ?? "?"),
  run: async (input, ctx) => {
    if (!getProject(ctx.projectId)) throw new Error(translate("The project no longer exists."));
    let voiceId = input.voice_id?.trim();
    let name = voiceId ?? "";
    if (!voiceId || input.voice_name) {
      const voices = await ctx.deps.listVoices();
      const wanted = (input.voice_name ?? input.voice_id ?? "").trim().toLocaleLowerCase();
      const found = voices.find((v) => v.id === voiceId) ?? voices.find((v) => v.name.toLocaleLowerCase() === wanted) ?? voices.find((v) => v.name.toLocaleLowerCase().includes(wanted));
      if (!wanted || !found) {
        const options = voices.slice(0, 40).map((v) => `${v.name} (${v.id}${v.labels ? `, ${Object.values(v.labels).join(", ")}` : ""})`).join("; ");
        throw new Error(translate("There is no voice called \"{0}\". Available: {1}", input.voice_name ?? input.voice_id ?? "", options));
      }
      voiceId = found.id;
      name = found.name;
    }
    const result = await changeProjectVoice(ctx.projectId, voiceId);
    const what = result.swapped
      ? translate("on the timeline ({0} voice clips re-timed in place; cuts and subtitles follow it)", result.swapped)
      : result.scenes ? translate("in {0} scenes of the script; it will be heard when the timeline is built", result.scenes) : translate("for the next narration");
    return translate("Voice changed to «{0}» {1}.", name, what) + (result.notes.length ? ` ${result.notes.join(" ")}` : "");
  },
});

const generateMusic = tool({
  name: "generate_music",
  description:
    "Crea música de fondo con IA (Google Lyria) a partir de una descripción y la pone bajo TODO el montaje, en lugar de la música que hubiera, baja bajo la voz y con un final suave. Sin montaje, queda como la música del guion. Describe estilo, instrumentos, ánimo y tempo; nunca nombres de artistas ni canciones (Lyria los rechaza). Siempre instrumental. Gasta crédito de la cuenta de Google del usuario.",
  schema: z.object({
    description: z.string().min(3).max(MUSIC_PROMPT_MAX).describe("Style, instruments, mood and tempo, e.g. 'calm lofi with soft piano and vinyl crackle, 80 bpm'"),
  }),
  label: (i) => translate("Create music: {0}", i.description.slice(0, 60)),
  run: async (input, ctx) => {
    const result = await createMusic(ctx.projectId, input.description);
    return result.edit
      ? translate("Music \"{0}\" ({1} s) {2} the whole montage, quiet under the voice. The user can adjust its volume in the inspector.", result.name, result.seconds, result.replaced ? translate("replaces the previous music under") : translate("placed under"))
      : translate("Music \"{0}\" created and chosen as the music of the script; it will be heard when the timeline is built or the video is generated.", result.name);
  },
});

export const AUDIO_TOOLS = [changeVoice, generateMusic] as unknown as AgentTool[];
