import type { CaptionStyleId, StepStatus, TemplateId, TransitionId, VideoFormat } from "@/lib/domain";
import type { PresetId } from "@/presets";
import type { SceneContent } from "@/templates/types";
import type { SceneAudioInfo } from "./scene-audio";
import type { ShotView } from "./scene-shots";
import type { VideoInfo } from "./video-panel";

/** What the studio does with sound in one click: another voice for the whole video, music made with AI. */
export interface StudioAudio {
  /** Resolves with an error to show, or null when the voice was changed. */
  changeVoice: (voiceId: string) => Promise<string | null>;
  /** Resolves with the new track's name in the music library, or an error to show. */
  createMusic: (description: string) => Promise<{ name: string } | { error: string }>;
  /** How long a new track has to last: the picture on the timeline, or the target of the script. */
  musicSeconds: number;
  /** There is music under the video already: a new track replaces it. */
  hasMusic: boolean;
  /** GEMINI_API_KEY is set. */
  musicAi: boolean;
}

/** Serializable view of a project for the studio and the result page. */
export interface EditorProject {
  edit: import("@/lib/editing/schema").EditDocument;
  id: string;
  title: string;
  topic: string;
  targetDurationSec: number;
  tone: string;
  format: VideoFormat;
  voiceId: string | null;
  preset: PresetId;
  captionStyle: CaptionStyleId;
  transition: TransitionId;
  /** "auto", "none" or a file name in storage/music. */
  music: string;
  sfx: boolean;
  /** What is in storage/music and storage/sfx right now. */
  audioLibrary: { music: string[]; sfx: number };
  /** Whether music can be made with AI here (GEMINI_API_KEY is set). */
  musicAi: boolean;
  scriptStatus: StepStatus;
  scriptError: string | null;
  scenes: { id: string; template: TemplateId; narration: string; content: SceneContent; visualQueries: string[] }[];
  /** B-roll shots per saved scene id. Read from props, like the audio. */
  shots: Record<string, ShotView[]>;
  /** Whether a b-roll provider is configured, and how to credit its results. */
  visuals: { available: boolean; credit: { label: string; url: string } | null };
  /** Audio state per saved scene id. Read from props so live refreshes don't touch edits. */
  audio: Record<string, SceneAudioInfo>;
  /** Full-video versions, newest first. */
  videos: VideoInfo[];
  /** Latest single-scene preview per scene id. */
  previews: Record<string, VideoInfo>;
  /** Editing in passes and the saved versions of the montage. */
  passes: import("@/lib/editing/passes-shared").PassesView;
}
