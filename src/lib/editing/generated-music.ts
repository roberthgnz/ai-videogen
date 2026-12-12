import { t as translate } from "@/lib/i18n";
import fs from "node:fs";
import path from "node:path";
import { generateLyriaMusic, LYRIA_SONG } from "@/lib/pipeline/audio/lyria";
import { prepareMusic } from "@/lib/pipeline/audio/music";
import { getProject, projectSettingsSchema, updateProjectSettings } from "@/lib/projects";
import { storagePaths } from "@/lib/storage";
import { importMedia } from "./media";
import { musicBed, pictureEnd } from "./music";
import { placeAsset } from "./place";
import { saveEditDocument } from "./repository";
import { editDuration, type EditDocument } from "./schema";

/** Longest description the user can write for a track. */
export const MUSIC_PROMPT_MAX = 400;

export interface GeneratedMusic {
  /** File name in the music library (storage/music). */
  name: string;
  /** Length it was made for, seconds. */
  seconds: number;
  /** Which Lyria model made it. */
  song: boolean;
  /** The montage with the music on it, when it was placed. */
  edit: EditDocument | null;
  clipId: string | null;
  /** It took the place of the music that was there. */
  replaced: boolean;
}

/**
 * Makes a background track with AI from a description («lofi tranquilo con piano»), keeps it in the music
 * library and, when the project has a montage, puts it under the whole video: in place of the music that
 * was there, or as a new bed, quiet under the voice and fading out at the end. A script project also
 * takes it as its music, so a video generated from the script sounds the same.
 */
export async function createMusic(projectId: string, description: string, options: { place?: boolean; signal?: AbortSignal } = {}): Promise<GeneratedMusic> {
  const text = description.trim().slice(0, MUSIC_PROMPT_MAX);
  if (text.length < 3) throw new Error(translate("Describe the music you want, for example: calm lofi with piano."));
  const p = getProject(projectId);
  if (!p) throw new Error(translate("Project not found."));
  // A script without a montage keeps it as its music; anything else gets it on the timeline.
  const place = options.place ?? (p.edit.clips.length > 0 || !p.scenes.length);
  const room = place ? pictureEnd(p.edit) || editDuration(p.edit) : p.targetDurationSec;
  const seconds = Math.round(Math.min(240, Math.max(5, room)));

  const track = await generateLyriaMusic(text, { seconds, signal: options.signal });
  const dir = storagePaths.music();
  fs.mkdirSync(dir, { recursive: true });
  const stem = `IA · ${text.replace(/[<>:"/\\|?*\x00-\x1f]/g, " ").replace(/\s+/g, " ").replace(/^\.+/, "").trim().slice(0, 48).trim()}`;
  let name = `${stem}.${track.extension}`;
  for (let n = 2; fs.existsSync(path.join(dir, name)); n++) name = `${stem} (${n}).${track.extension}`;
  fs.writeFileSync(path.join(dir, name), track.audio);

  if (p.scenes.length) {
    updateProjectSettings(projectId, projectSettingsSchema.parse({
      topic: p.topic, targetDurationSec: p.targetDurationSec, tone: p.tone, format: p.format, voiceId: p.voiceId,
      preset: p.preset, captionStyle: p.captionStyle, transition: p.transition, music: name, sfx: p.sfx,
    }));
  }
  const result = { name, seconds, song: track.model === LYRIA_SONG };
  if (!place) return { ...result, edit: null, clipId: null, replaced: false };

  // As long as the video, with a soft ending: a song is never cut mid-phrase at the last frame.
  const fitted = await prepareMusic(name, seconds, options.signal, { fadeOutSec: 2.5 });
  const imported = await importMedia(projectId, new File([fs.readFileSync(fitted)], `${stem}.mp3`));
  const asset = imported.assets.at(-1)!;
  const bed = musicBed(imported, asset.id);
  let next: EditDocument;
  let clipId: string;
  if (bed) {
    clipId = bed.id;
    const duration = Math.min(asset.duration, Math.max(bed.duration, room - bed.start));
    next = { ...imported, clips: imported.clips.map((c) => c.id === bed.id ? { ...c, assetId: asset.id, in: 0, duration: Math.round(duration * 1000) / 1000, speed: undefined } : c) };
  } else {
    next = placeAsset(imported, asset);
    clipId = next.clips.at(-1)!.id;
  }
  const edit = saveEditDocument(projectId, next, true);
  return { ...result, edit, clipId, replaced: !!bed };
}
