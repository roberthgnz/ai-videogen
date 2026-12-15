import { setTimeout as sleep } from "node:timers/promises";
import { defaultDeps, type AgentDeps } from "./agent/tools";
import type { ProjectTtsOutcome, SceneTtsOutcome } from "./pipeline/steps/tts";
import { cancelVideo, isRenderActive } from "./pipeline/steps/video";
import { getVideo } from "./projects";
import { resolveInStorage } from "./storage";

export interface JobProgress {
  videoId: string;
  /** The render's current stage, or its status when it has none. */
  stage: string;
  /** 0 to 100. */
  progress: number;
}

export interface ExportedVideo {
  id: string;
  /** Absolute path of the MP4: the copy that was asked for, or the one in storage. */
  path: string;
  duration: number | null;
}

export interface FinishedJobs {
  videos: ExportedVideo[];
  audio: SceneTtsOutcome[];
}

/**
 * Follows only the renders and voice jobs started through `deps`. The studio's job registries live in one
 * process, so a caller outside the web app waits here for what it started instead of polling the UI.
 */
export function trackJobs(options: { onProgress?: (progress: JobProgress) => void } = {}) {
  const renders: string[] = [];
  const voices: Promise<ProjectTtsOutcome>[] = [];
  const deps: AgentDeps = {
    ...defaultDeps,
    startVideo(id, opts) {
      const result = defaultDeps.startVideo(id, opts);
      if (result.ok) renders.push(result.videoId);
      return result;
    },
    startTts(id, opts) {
      return defaultDeps.startTts(id, { ...opts, onJob: job => voices.push(job) });
    },
  };

  function cancel() {
    for (const id of renders) cancelVideo(id);
  }

  /** Waits for every job; throws the first render or voice error. */
  async function finish(): Promise<FinishedJobs> {
    const videos: ExportedVideo[] = [];
    for (const id of renders) {
      let last = "";
      while (isRenderActive(id)) {
        const video = getVideo(id);
        if (video) {
          const stage = video.stage ?? video.status;
          const progress = Math.round(video.progress);
          if (last !== `${stage} ${progress}`) options.onProgress?.({ videoId: id, stage, progress });
          last = `${stage} ${progress}`;
        }
        await sleep(400);
      }
      const video = getVideo(id);
      if (video?.status !== "done" || !video.outputPath || video.error) {
        throw new Error(video?.error || `Render ${id}: ${video?.status ?? "not found"}`);
      }
      videos.push({ id, path: video.savedPath ?? resolveInStorage(video.outputPath), duration: video.durationSec });
    }
    const audio = await Promise.all(voices);
    for (const outcome of audio) if (!outcome.ok) throw new Error(outcome.error);
    return { videos, audio: audio.flatMap(outcome => outcome.scenes) };
  }

  return { deps, cancel, finish, hasRender: () => renders.some(isRenderActive) };
}
