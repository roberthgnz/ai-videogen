"use server";

import { t as translate } from "@/lib/i18n";
import { refresh } from "next/cache";
import { isAgentBusy } from "@/lib/agent/run";
import { changeProjectVoice } from "@/lib/editing/change-voice";
import { createMusic, MUSIC_PROMPT_MAX } from "@/lib/editing/generated-music";
import type { EditDocument } from "@/lib/editing/schema";
import { listMusic } from "@/lib/pipeline/audio/music";
import { errorMessage } from "@/lib/pipeline/errors";
import { getProject } from "@/lib/projects";

// Local single-user app (bound to 127.0.0.1): no auth checks by design.

export type VoiceChangeResult =
  | { ok: true; edit: EditDocument | null; message: string; notes: string[] }
  | { ok: false; error: string };

/**
 * Who narrates the video, changed in one click: the project's voice, the voice of every scene and every
 * narration on the timeline (re-timed in place, the user's edits stay). Spends voice credit for new takes.
 */
export async function changeVoiceAction(projectId: string, voiceId: string): Promise<VoiceChangeResult> {
  try {
    if (!getProject(projectId)) throw new Error(translate("Project not found."));
    if (typeof voiceId !== "string" || !voiceId.trim() || voiceId.length > 100) throw new Error(translate("Choose a voice from the list."));
    if (isAgentBusy(projectId)) throw new Error(translate("Wait till the agent's done."));
    const result = await changeProjectVoice(projectId, voiceId.trim());
    refresh();
    const message = result.swapped
      ? translate("Voice changed on the timeline ({0}). Cuts, subtitles and your edits follow the new voice.", result.swapped === 1 ? translate("1 voice clip") : translate("{0} voice clips", result.swapped))
      : result.scenes
        ? translate("Voice changed in {0}. It will be heard when you build the timeline or generate the video.", result.scenes === 1 ? translate("1 scene") : translate("{0} scenes", result.scenes))
        : translate("Voice saved. The next narration will use it.");
    return { ok: true, edit: result.edit, message, notes: result.notes };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

export type MusicResult =
  | { ok: true; name: string; edit: EditDocument | null; clipId: string | null; message: string; music: string[] }
  | { ok: false; error: string };

/**
 * A background track made with AI from the user's description. `place`: put it under the montage (in
 * place of the music there); otherwise it is only added to the library and chosen as the project's music.
 */
export async function createMusicAction(projectId: string, description: string, place: boolean): Promise<MusicResult> {
  try {
    if (!getProject(projectId)) throw new Error(translate("Project not found."));
    if (typeof description !== "string" || description.length > MUSIC_PROMPT_MAX * 2) throw new Error(translate("Describe the music in a few words."));
    if (isAgentBusy(projectId)) throw new Error(translate("Wait till the agent's done."));
    const result = await createMusic(projectId, description, { place: place === true });
    refresh();
    const message = result.edit
      ? result.replaced
        ? translate("New music under the video, in place of the previous one. Listen to it and adjust its volume in the inspector.")
        : translate("Music added under the whole video. Listen to it and adjust its volume in the inspector.")
      : translate("Music created and chosen for this video: \"{0}\".", result.name);
    return { ok: true, name: result.name, edit: result.edit, clipId: result.clipId, message, music: listMusic() };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}
