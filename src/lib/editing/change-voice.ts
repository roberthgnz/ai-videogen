import { t as translate } from "@/lib/i18n";
import { createHash } from "node:crypto";
import path from "node:path";
import { alignWords } from "@/lib/pipeline/alignment";
import { prepareMusic, resolveMusic } from "@/lib/pipeline/audio/music";
import { errorMessage } from "@/lib/pipeline/errors";
import { probeDuration } from "@/lib/media/ffprobe";
import { runTtsForProject } from "@/lib/pipeline/steps/tts";
import { getCachedTts, type CachedTts } from "@/lib/pipeline/tts";
import { getProject, projectSettingsSchema, updateProjectSettings, type ProjectWithRelations } from "@/lib/projects";
import { isNarration } from "./music";
import { saveEditDocument } from "./repository";
import { editDuration, VOICEOVER_PREFIX, type EditDocument } from "./schema";
import { generatedId, hasScriptTimeline, registerGeneratedFile, registerSceneVoice, sceneVoiceId } from "./script-timeline";
import { readVoiceoverContext, voiceoverContext } from "./voiceover";
import { swapVoices, type VoiceSwap } from "./voice-swap";

export interface VoiceChange {
  /** The montage with the new voice, or null when there was no voice on the timeline to change. */
  edit: EditDocument | null;
  /** Scenes of the script now spoken by the new voice. */
  scenes: number;
  /** Narration files replaced on the timeline. */
  swapped: number;
  /** What could not be done, in the user's words. */
  notes: string[];
}

/**
 * Changes who narrates the video in one go: the project's voice, the voice of every scene of the script
 * (cached takes are free) and every narration already on the timeline, re-timed in place so cuts,
 * subtitles and the user's own edits keep following the words. Nothing is rebuilt.
 */
export async function changeProjectVoice(projectId: string, voiceId: string, options: { tts?: CachedTts } = {}): Promise<VoiceChange> {
  const before = getProject(projectId);
  if (!before) throw new Error(translate("Project not found."));
  const tts = options.tts ?? getCachedTts();
  const notes: string[] = [];
  const oldScenes = new Map(before.scenes.map((s) => [s.id, { hash: s.audioHash, words: s.words ?? [], duration: s.audioDurationSec }]));
  updateProjectSettings(projectId, settingsWith(before, voiceId));

  // The script: every scene that already had a voice gets the new one.
  let scenes = 0;
  const voiced = before.scenes.filter((s) => s.audioHash && s.narration.trim());
  if (voiced.length) {
    const result = await runTtsForProject(projectId, { tts, sceneIds: voiced.map((s) => s.id) });
    scenes = result.scenes.filter((s) => s.ok).length;
    if (!result.ok && result.error) notes.push(result.error);
  }

  const p = getProject(projectId);
  if (!p) throw new Error(translate("The project no longer exists."));
  const swaps: VoiceSwap[] = [];
  const onTimeline = new Set(p.edit.clips.map((c) => c.assetId));

  // Scene voices laid by «Montar la línea de tiempo».
  if (hasScriptTimeline(p.edit)) {
    for (const [index, scene] of p.scenes.entries()) {
      const old = oldScenes.get(scene.id);
      if (!old?.hash || !old.duration || !scene.audioHash || !scene.audioPath || scene.audioHash === old.hash) continue;
      const from = sceneVoiceId(old.hash);
      if (!onTimeline.has(from)) continue;
      try {
        const to = await registerSceneVoice(projectId, scene, index);
        swaps.push({ from, to, oldWords: old.words, newWords: scene.words ?? [], oldDuration: old.duration });
      } catch (error) {
        notes.push(translate("The new voice of scene {0} could not be added: {1}", index + 1, errorMessage(error)));
      }
    }
  }

  // Voice-overs the assistant put over the user's own footage: each file remembers the sentence it says.
  const lines = p.edit.assets.filter((a) => isNarration(a) && onTimeline.has(a.id) && !swaps.some((s) => s.from === a.id));
  let unknown = 0;
  for (const asset of lines) {
    const line = readVoiceoverContext(asset.context);
    if (!line) { if (!asset.id.startsWith("guion-")) unknown++; continue; }
    if (line.voiceId === voiceId) continue;
    try {
      const take = await tts.get({ text: line.text, voiceId });
      const old = tts.lookup({ text: line.text, voiceId: line.voiceId });
      const hash = createHash("sha1").update(take.hash).digest("hex").slice(0, 16);
      const to = await registerGeneratedFile(projectId, {
        id: `locucion-${hash}`,
        name: asset.name.startsWith(VOICEOVER_PREFIX) ? asset.name.replace(/\.[^.]+$/, "") + (path.extname(take.audioPath) || ".mp3") : `${VOICEOVER_PREFIX}${asset.name}`,
        kind: "audio",
        file: take.audioPath,
        context: voiceoverContext(voiceId, line.text),
      });
      swaps.push({
        from: asset.id,
        to,
        oldWords: old ? alignWords(line.text, old.alignment) : [],
        newWords: alignWords(line.text, take.alignment),
        oldDuration: asset.duration,
      });
    } catch (error) {
      notes.push(translate("A sentence of the voiceover could not be said with the new voice: {0}", errorMessage(error)));
    }
  }
  if (unknown) notes.push(translate("{0} on the timeline does not say which text it reads: ask the assistant to say it again with the new voice.", unknown === 1 ? translate("A voice file") : translate("{0} voice files", unknown)));

  if (!swaps.length) return { edit: null, scenes, swapped: 0, notes };
  const { doc, swapped } = swapVoices(p.edit, swaps);
  const withMusic = await refitScriptMusic(projectId, p, doc, notes);
  const edit = saveEditDocument(projectId, withMusic, true);
  return { edit, scenes, swapped, notes };
}

function settingsWith(p: ProjectWithRelations, voiceId: string) {
  return projectSettingsSchema.parse({
    topic: p.topic, targetDurationSec: p.targetDurationSec, tone: p.tone, format: p.format, voiceId,
    preset: p.preset, captionStyle: p.captionStyle, transition: p.transition, music: p.music, sfx: p.sfx,
  });
}

/**
 * The script's music was cut to the old length: when the new voice makes the video longer, the same song
 * is cut again to the new length so it does not stop before the end.
 */
async function refitScriptMusic(projectId: string, p: ProjectWithRelations, doc: EditDocument, notes: string[]): Promise<EditDocument> {
  const bed = doc.clips.find((c) => c.assetId.startsWith("guion-musica"));
  const asset = bed && doc.assets.find((a) => a.id === bed.assetId);
  const total = editDuration(doc);
  if (!bed || !asset || bed.start + bed.duration >= total - 0.05) return doc;
  const track = resolveMusic(p.music, projectId);
  if (!track) return doc;
  try {
    const file = await prepareMusic(track, total - bed.start);
    const id = generatedId("musica", path.basename(file));
    const fitted = await registerGeneratedFile(projectId, { id, name: track, kind: "audio", file, context: asset.context });
    const duration = Math.min(fitted.duration || (await probeDuration(file)), total - bed.start);
    // The shorter cut stays in the library too: undoing the change in the studio points back to it.
    const assets = [...doc.assets.filter((a) => a.id !== id), fitted];
    return { ...doc, assets, clips: doc.clips.map((c) => c.id === bed.id ? { ...c, assetId: id, in: 0, duration: Math.round(duration * 1000) / 1000 } : c) };
  } catch (error) {
    notes.push(translate("The music could not be lengthened to the new duration: {0}", errorMessage(error)));
    return doc;
  }
}
