/**
 * Public entry of the VideoGen engine: what a script, the CLI or another app uses to edit without the studio.
 * It runs in Node and needs no Next.js, React or Tauri. Phase 1 of the split moves it to @videogen/core.
 *
 *   const editor = new VideoGen({ storageDir: "./storage" });
 *   const project = editor.createProject({ title: "Mi vídeo", format: "vertical" });
 *   await project.import("entrevista.mp4", { place: true });
 *   await project.removeSilences();
 *   await project.addCaptions();
 *   await project.export("resultado.mp4");
 */
import { stat, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { t as translate } from "./i18n";
import { configureRuntime, type RuntimeConfig } from "./runtime-config";
import { MAX_TITLE_CHARS, createProject, getProject, listProjects, projectSettingsSchema, updateProjectSettings } from "./projects";
import { AGENT_TOOLS, defaultDeps, runToolDirect, toolSpecs, type AgentContext, type AgentTool, type ToolSpec } from "./agent/tools";
import { approveFromStudio } from "./agent/pass-approval";
import { importGlobalAssetToProject, listGlobalAssets } from "./global-assets";
import { importMedia, MAX_UPLOAD_BYTES } from "./editing/media";
import { fileReference } from "./editing/references";
import { placeAsset } from "./editing/place";
import { saveEditDocument } from "./editing/repository";
import { editDocumentSchema, parseSubtitles, type EditDocument } from "./editing/schema";
import { fitChangedTimeline } from "./editing/timeline";
import { listVersions, passesView, setPassMode } from "./editing/passes";
import type { EditPass, PassMode } from "./editing/passes-shared";
import { listStyleProfiles, assignStyleProfile } from "./style-profile/store";
import type { AgentSuggestion, VideoFormat } from "./domain";
import { trackJobs, type ExportedVideo, type JobProgress } from "./jobs";
import { storagePaths } from "./storage";
import type { SceneTtsOutcome } from "./pipeline/steps/tts";

export type { RuntimeConfig } from "./runtime-config";
export type { ExportedVideo, JobProgress } from "./jobs";
export type { ToolSpec } from "./agent/tools";
export type { EditDocument, EditAsset, EditClip, EditOverlay } from "./editing/schema";
export { editDocumentSchema, editDuration, parseSubtitles, splitClip } from "./editing/schema";
export { moveItem, placedItems, removeItems, trimItem } from "./editing/timeline";
export { EDIT_PASSES, PASS_MODES, type EditPass, type PassMode } from "./editing/passes-shared";
export { VIDEO_FORMATS, type VideoFormat } from "./domain";

export const EXPORT_QUALITIES = ["draft", "looks", "delivery"] as const;
export type ExportQuality = (typeof EXPORT_QUALITIES)[number];

/** The keys a whole timeline must carry: a missing list would otherwise default to empty and erase that list. */
const TIMELINE_KEYS = ["revision", "enabled", "duration", "background", "assets", "clips", "overlays", "references"] as const;

/** Every tool but the chat's suggestion buttons, which only mean something inside a conversation. */
const PUBLIC_TOOLS: AgentTool[] = AGENT_TOOLS.filter((t) => t.name !== "propose_actions");

export interface ExportOptions {
  quality?: ExportQuality;
  format?: VideoFormat;
  /** Montage or script; the studio picks one when left out. */
  source?: "montage" | "script";
  onProgress?: (progress: JobProgress) => void;
  /** Aborting cancels the render. */
  signal?: AbortSignal;
}

export interface ToolRunOptions {
  onProgress?: (progress: JobProgress) => void;
  signal?: AbortSignal;
}

/** What a tool did, after the renders and voice jobs it started have finished. */
export interface ToolOutcome {
  tool: string;
  /** The tool's own reply. */
  text: string;
  /** A note the tool left for the user, or its reply. */
  message: string;
  revision: number;
  videos: ExportedVideo[];
  audio: SceneTtsOutcome[];
  /** Base64 JPEG previews some tools leave so the cut can be checked. */
  images: string[];
  suggestions: AgentSuggestion[];
}

export interface ImportedFile {
  assetId: string;
  name: string;
  referenceId?: string;
  clipId?: string;
  revision: number;
}

export class VideoGen {
  /** Without options the engine keeps the environment's folders, as the web app does. */
  constructor(config: RuntimeConfig = {}) {
    configureRuntime(config);
  }

  projects() {
    return listProjects().map(({ id, title, format, edit, sceneCount }) => ({ id, title, format, revision: edit.revision, sceneCount }));
  }

  createProject(options: { title: string; format?: VideoFormat }): Project {
    const created = createProject({
      title: z.string().trim().min(1).max(MAX_TITLE_CHARS).parse(options.title),
      format: projectSettingsSchema.shape.format.parse(options.format ?? "vertical"),
    });
    return new Project(created.id);
  }

  /** Throws when the project does not exist. */
  project(id: string): Project {
    const project = new Project(id);
    project.info();
    return project;
  }

  /** The studio's tools with their JSON Schema; run one with `project.runTool`. */
  tools(): ToolSpec[] {
    return toolSpecs(PUBLIC_TOOLS);
  }

  voices() {
    return defaultDeps.listVoices();
  }

  library() {
    return listGlobalAssets();
  }

  styles() {
    return listStyleProfiles();
  }
}

export class Project {
  constructor(readonly id: string) {}

  /** Project, scenes, files, montage and exports as stored now. */
  info() {
    const found = getProject(this.id);
    if (!found) throw new Error(translate("Project not found: {0}", this.id));
    return found;
  }

  timeline(): EditDocument {
    return this.info().edit;
  }

  /** Folder of the project's files inside storage. */
  folder(): string {
    return storagePaths.project(this.id);
  }

  /** Applies a change to the montage, closes what it leaves out of bounds and saves a new revision. */
  edit(change: (doc: EditDocument) => EditDocument): EditDocument {
    const { edit } = this.info();
    return saveEditDocument(this.id, { ...fitChangedTimeline(edit, change(edit)), enabled: true });
  }

  /** Replaces the whole timeline. A stale revision is rejected; keep the IDs from `timeline()`. */
  saveTimeline(doc: unknown): EditDocument {
    this.info();
    const raw = z.record(z.string(), z.unknown()).parse(doc);
    const missing = TIMELINE_KEYS.find((key) => !Object.hasOwn(raw, key));
    if (missing) throw new Error(translate("{0} is missing: send a complete timeline document.", missing));
    return saveEditDocument(this.id, editDocumentSchema.strict().parse(raw));
  }

  settings() {
    return projectSettingsSchema.parse(this.info());
  }

  /** Changes only the fields given. */
  updateSettings(patch: Record<string, unknown>) {
    const next = projectSettingsSchema.strict().parse({ ...this.settings(), ...patch });
    updateProjectSettings(this.id, next);
    return this.settings();
  }

  /** Imports local files in order. `place` puts them on the timeline; `reference` keeps them to guide style or script. */
  async import(files: string | string[], options: { place?: boolean; reference?: boolean } = {}): Promise<ImportedFile[]> {
    if (options.place && options.reference) throw new Error(translate("Choose place or reference, not both."));
    this.info();
    const results: ImportedFile[] = [];
    for (const name of typeof files === "string" ? [files] : files) {
      const file = path.resolve(name);
      const info = await stat(file);
      if (!info.isFile() || !info.size || info.size > MAX_UPLOAD_BYTES) throw new Error(translate("Not a valid file, or larger than 256 MB: {0}", file));
      let doc = await importMedia(this.id, new File([await readFile(file)], path.basename(file)), { place: options.place });
      const asset = doc.assets.at(-1)!;
      const reference = options.reference ? fileReference(asset) : undefined;
      if (reference) doc = saveEditDocument(this.id, { ...doc, references: [...doc.references, reference] });
      results.push({
        assetId: asset.id, name: asset.name, referenceId: reference?.id,
        clipId: doc.clips.find((c) => c.assetId === asset.id)?.id, revision: doc.revision,
      });
    }
    return results;
  }

  importFromLibrary(globalAssetId: string, options: { place?: boolean } = {}): EditDocument {
    return importGlobalAssetToProject(this.id, globalAssetId, options);
  }

  /** Puts a project file on the timeline. */
  place(assetId: string): EditDocument {
    return this.edit((doc) => {
      const asset = doc.assets.find((a) => a.id === assetId);
      if (!asset || asset.kind === "document") throw new Error(translate("Choose a video, image or audio file of the project."));
      return placeAsset(doc, asset);
    });
  }

  /** Unlinks an unused file from the project; it stays in the library. */
  detach(assetId: string): EditDocument {
    const { edit } = this.info();
    const assets = edit.assets.filter((a) => a.id !== assetId);
    if (assets.length === edit.assets.length) throw new Error(translate("File not found."));
    if (edit.clips.some((c) => c.assetId === assetId) || edit.references.some((r) => r.assetId === assetId)) {
      throw new Error(translate("Remove the clips and references that use the file first."));
    }
    return saveEditDocument(this.id, { ...edit, assets }, true);
  }

  /** Adds SRT or VTT subtitles. `replace` drops the current subtitles and keeps the other texts. */
  addSubtitles(text: string, options: { replace?: boolean } = {}): EditDocument {
    const cues = parseSubtitles(text);
    return this.edit((doc) => ({ ...doc, overlays: [...doc.overlays.filter((o) => !options.replace || o.kind !== "caption"), ...cues] }));
  }

  /**
   * Cuts the silences of the given clips and keeps everything else in sync. Without clipIds: every video
   * clip, or every audio clip when the montage has no video.
   */
  async removeSilences(options: { clipIds?: string[] } & ToolRunOptions = {}): Promise<ToolOutcome[]> {
    const targets = options.clipIds ?? this.speechClips().map((c) => c.id);
    const outcomes: ToolOutcome[] = [];
    for (const clipId of targets) {
      const clip = this.timeline().clips.find((c) => c.id === clipId);
      if (!clip) {
        // A clip another cut split no longer exists under its old ID; one the caller named must exist.
        if (options.clipIds) throw new Error(translate("Clip not found: {0}", clipId));
        continue;
      }
      outcomes.push(await this.runTool("analyze_media", { assetId: clip.assetId, clipId, operation: "silences" }, options));
    }
    return outcomes;
  }

  /**
   * Transcribes the real audio and adds subtitles that follow the words left in the montage. Without
   * assetIds: the files of the clips `removeSilences` would use. A local model may download the first time.
   */
  async addCaptions(options: { assetIds?: string[] } & ToolRunOptions = {}): Promise<ToolOutcome[]> {
    const assetIds = options.assetIds ?? [...new Set(this.speechClips().map((c) => c.assetId))];
    const outcomes: ToolOutcome[] = [];
    for (const assetId of assetIds) {
      outcomes.push(await this.runTool("analyze_media", { assetId, operation: "transcribe", addCaptions: true }, options));
    }
    return outcomes;
  }

  /**
   * Runs one studio tool with JSON input, as the assistant would, and waits for the renders and voice it
   * starts. Calling a tool asks for its work, including any paid provider call.
   */
  async runTool(name: string, input: Record<string, unknown> = {}, options: ToolRunOptions = {}): Promise<ToolOutcome> {
    this.info();
    const jobs = trackJobs({ onProgress: options.onProgress });
    const ctx: AgentContext = { projectId: this.id, deps: jobs.deps, suggestions: [], signal: options.signal };
    const result = await runToolDirect(name, input, ctx);
    if (!result.ok) throw new Error(result.error);
    options.signal?.addEventListener("abort", jobs.cancel, { once: true });
    try {
      const { videos, audio } = await jobs.finish();
      return {
        tool: name, text: result.message, message: ctx.message ?? result.message, revision: this.timeline().revision,
        videos, audio, images: ctx.images ?? [], suggestions: ctx.suggestions,
      };
    } finally {
      options.signal?.removeEventListener("abort", jobs.cancel);
    }
  }

  /** Renders the MP4 and waits for it. With `output`, also saves a copy there without overwriting a file. */
  async export(output?: string, options: ExportOptions = {}): Promise<ExportedVideo> {
    if (output !== undefined && !/\.mp4$/i.test(output)) throw new Error(translate("The export file must end in .mp4."));
    const jobs = trackJobs({ onProgress: options.onProgress });
    const started = jobs.deps.startVideo(this.id, {
      quality: z.enum(EXPORT_QUALITIES).parse(options.quality ?? "looks"),
      source: options.source,
      format: options.format,
      saveTo: output === undefined ? undefined : path.resolve(output),
    });
    if (!started.ok) throw new Error(started.error);
    options.signal?.addEventListener("abort", jobs.cancel, { once: true });
    try {
      const { videos } = await jobs.finish();
      return videos[0];
    } finally {
      options.signal?.removeEventListener("abort", jobs.cancel);
    }
  }

  versions() {
    return listVersions(this.id, this.timeline());
  }

  passes() {
    this.info();
    return passesView(this.id);
  }

  setPassMode(mode: PassMode) {
    this.info();
    setPassMode(this.id, mode);
    return passesView(this.id);
  }

  /** The user's own approval up to a pass; saves a version. */
  approve(pass: EditPass) {
    this.info();
    return approveFromStudio(this.id, pass, false);
  }

  /** Assigns a style profile, or removes it with null. */
  setStyle(profileId: string | null) {
    this.info();
    const result = assignStyleProfile(this.id, profileId);
    if (!result.ok) throw new Error(result.error);
    return result;
  }

  private speechClips() {
    const { clips, assets } = this.timeline();
    const kindOf = (assetId: string) => assets.find((a) => a.id === assetId)?.kind;
    const video = clips.filter((c) => kindOf(c.assetId) === "video");
    return video.length ? video : clips.filter((c) => kindOf(c.assetId) === "audio");
  }
}
