"use client";

import { t as translate } from "@/lib/i18n";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Select, SelectItem } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/dropdown-menu";
import { ColorField, EditorIcon, KeyboardHelp, NumberField, ToolButton, VolumeField } from "./desktop-controls";
import { LIBRARY_PANELS, WorkspaceLibrary, ExportDialog, type ExportTarget, type LibraryPanel } from "./studio-panels";
import { StudioTimeline } from "./studio-timeline";
import { assetLane, fitChangedTimeline, layeredClips, mergeSavedEdit, moveItem, removeItems, trimItem, withTracks, type TimelineKind } from "@/lib/editing/timeline";
import { MAX_PROJECT_TITLE_CHARS, type VideoFormat } from "@/lib/domain";
import "./studio.css";
import { isNarration, musicBed, musicClipDefaults, pictureEnd, syncMusic } from "@/lib/editing/music";
import { fileReference, needsTranscript, transcriptText } from "@/lib/editing/references";
import { captionsForClips, clipSpeed, editDuration, keptRanges, MAX_EDIT_CLIPS, MAX_EDIT_OVERLAYS, newOverlay, parseSubtitles, sourceSpan, splitClip, rippleSilences,
  type EditAsset, type EditClip, type EditDocument, type EditOverlay } from "@/lib/editing/schema";
import { montageCaptions, replaceSourceCaptions } from "@/lib/editing/transcript";
import { startVideoAction, cancelVideoAction } from "./actions";
import { applyClipEffects, type EffectsRequest } from "@/lib/editing/effects";
import { CLIP_MOTIONS, CLIP_TRANSITIONS, MOTION_LABELS, SPEED_CHOICES, speedLabel, TRANSITION_LABELS } from "@/lib/editing/motion";
import { sendAgentMessageAction, undoAgentTurnAction } from "./agent-actions";
import { saveEditAction, loadRenderedVideoAction, removeAssetAction, addGlobalAssetToProjectAction } from "./edit-actions";
import { EditCanvas } from "./edit-canvas";
import type { EditorProject, StudioAudio } from "./types";
import { changeVoiceAction, createMusicAction } from "./audio-actions";
import { VoiceSwitcher } from "./voice-switcher";
import type { AgentView } from "./studio";
import type { ExportQuality } from "@/lib/app-settings-shared";
import { ScriptTools } from "./script-tools";
import { AgentChat } from "./agent-chat";
import { SideResizer } from "./side-resizer";
import type { UploadingFile } from "./asset-card";
import { ExportHistory } from "./export-history";
import { STAGES } from "./video-panel";
import { PassChip, PassesNow, passesShown, PassesStrip } from "./passes-panel";
import { saveVideo } from "@/lib/desktop";

const round = (n: number) => Math.round(n * 1000) / 1000;
const uploadKind = (file: File): UploadingFile["kind"] => file.type.startsWith("video/") ? "video" : file.type.startsWith("image/") ? "image" : file.type.startsWith("audio/") ? "audio" : "document";
/** A multipart POST that reports how much has gone up (fetch cannot). Resolves with the JSON reply. */
function postWithProgress(url: string, body: FormData, onProgress: (percent: number) => void): Promise<{ ok: boolean; data: { error?: string; edit?: EditDocument } }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress((e.loaded / e.total) * 100); };
    xhr.upload.onload = () => onProgress(100);
    xhr.onload = () => { try { resolve({ ok: xhr.status >= 200 && xhr.status < 300, data: JSON.parse(xhr.responseText) }); } catch { reject(new Error(translate("Unvalid server response."))); } };
    xhr.onerror = () => reject(new Error(translate("The connection was lost when the file was uploaded.")));
    xhr.send(body);
  });
}
/** Minutes, seconds and hundredths: what the transport shows. */
function clock(seconds: number) { const cs = Math.max(0, Math.round(seconds * 100)); return `${Math.floor(cs / 6000)}:${String(Math.floor(cs / 100) % 60).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`; }
const libraryMediaQuery = "(min-width: 1200px)";
function subscribeLibraryWidth(onChange: () => void) { const query = window.matchMedia(libraryMediaQuery); query.addEventListener('change', onChange); return () => query.removeEventListener('change', onChange); }
/** Below this width the side panel would cover the preview, so it starts closed. */
const sideMediaQuery = "(min-width: 740px)";
function subscribeSideWidth(onChange: () => void) { const query = window.matchMedia(sideMediaQuery); query.addEventListener('change', onChange); return () => query.removeEventListener('change', onChange); }

export function MediaWorkspace({ project, agent, exportQuality, exportFolder }: { project: EditorProject; agent: AgentView; exportQuality: ExportQuality; exportFolder: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [doc, setDoc] = useState(project.edit);
  const [baseline, setBaseline] = useState(() => JSON.stringify(project.edit));
  const [remoteRevision, setRemoteRevision] = useState(project.edit.revision);
  const [history, setHistory] = useState<EditDocument[]>([]);
  const [future, setFuture] = useState<EditDocument[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  /** The assistant reply whose undo waits for the user's confirmation (the montage changed after it). */
  const [undoAsk, setUndoAsk] = useState<string | null>(null);
  const [panel, setPanel] = useState<LibraryPanel>(searchParams.get("panel") === "exports" ? "exports" : "media");
  const wide = useSyncExternalStore(subscribeLibraryWidth, () => window.matchMedia(libraryMediaQuery).matches, () => true);
  const [libraryOpen, setLibraryOpen] = useState<boolean | null>(() => panel === "exports" ? true : null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const roomy = useSyncExternalStore(subscribeSideWidth, () => window.matchMedia(sideMediaQuery).matches, () => true);
  const [assistantChoice, setAssistantOpen] = useState<boolean | null>(null);
  const assistantOpen = assistantChoice ?? (roomy && panel !== "exports" && (agent.busy || agent.messages.length > 0 || agent.approvals.length > 0));
  const showLibrary = (libraryOpen ?? wide) && (roomy || (!assistantOpen && !inspectorOpen));
  const [scriptDirty, setScriptDirty] = useState(false);
  const saveScript = useRef<(() => Promise<boolean>) | null>(null);
  const [uploads, setUploads] = useState<UploadingFile[]>([]);
  const [scriptTab, setScriptTab] = useState<"scenes" | "settings">("scenes");
  const [dismissedRun, setDismissedRun] = useState<string | null>(null);
  const generatedVideo = useRef<HTMLVideoElement>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [canvasZoom, setCanvasZoom] = useState<string>("fit");
  const [exportOpen, setExportOpen] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [cancellingRun, setCancellingRun] = useState<string | null>(null);
  /** The export started from this window: when it finishes, the toast says where it was saved. */
  const [launchedRun, setLaunchedRun] = useState<string | null>(null);
  const projectTitle = project.title || project.topic.trim().slice(0, MAX_PROJECT_TITLE_CHARS).trimEnd() || translate("Untitled");
  const [title, setTitle] = useState(projectTitle);
  const [format, setFormat] = useState<VideoFormat>(project.format);
  const [savedDetails, setSavedDetails] = useState({ title: projectTitle, format: project.format });
  const metadata = JSON.stringify([projectTitle, project.format]);
  const [incomingMetadata, setIncomingMetadata] = useState(metadata);
  if (metadata !== incomingMetadata) {
    if (title === savedDetails.title && format === savedDetails.format) {
      setTitle(projectTitle); setFormat(project.format); setSavedDetails({ title: projectTitle, format: project.format });
    }
    setIncomingMetadata(metadata);
  }
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [interacting, setInteracting] = useState(false);
  const [generatedPreview, setGeneratedPreview] = useState<string | null>(null);
  /** The montage as a timeline drag would leave it, shown on the canvas while the drag lasts. */
  const [preview, setPreview] = useState<EditDocument | null>(null);
  /** The main video track keeps its clips back to back. */
  const [magnetic, setMagnetic] = useState(true);
  const [dragFiles, setDragFiles] = useState(false);
  const ownRevision = useRef(project.edit.revision);
  const savePromise = useRef<ReturnType<typeof saveEditAction> | null>(null);
  const historyGroup = useRef<string | null>(null);
  const historyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const playbackTime = useRef(0);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [referenceOnly, setReferenceOnly] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [guides, setGuides] = useState(false);
  const uploadRef = useRef<HTMLInputElement>(null);
  const subtitleRef = useRef<HTMLInputElement>(null);
  const toolRailRef = useRef<HTMLElement>(null);
  const assistantButtonRef = useRef<HTMLButtonElement>(null);
  const serialized = useMemo(() => JSON.stringify(doc), [doc]);
  const dirty = serialized !== baseline || title.trim() !== savedDetails.title || format !== savedDetails.format;
  // A refresh from our own action can arrive before its return value. Let accept() merge it first.
  if (!saving && !working && project.edit.revision > (dirty ? remoteRevision : doc.revision)) {
    if (!dirty) {
      setDoc(project.edit); setBaseline(JSON.stringify(project.edit)); setTitle(projectTitle); setFormat(project.format);
      setSavedDetails({ title: projectTitle, format: project.format }); setHistory([]); setFuture([]);
      setSaveError(null); setPlaying(false);
    }
    setRemoteRevision(project.edit.revision);
  }
  const renders = useMemo(() => [...project.videos, ...Object.values(project.previews)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [project.videos, project.previews]);
  const running = renders.find((v) => ["queued", "composing", "rendering"].includes(v.status));
  const locked = !!working || agent.busy;
  const latest = project.videos.find((v) => v.status === "done" && v.url);
  const hasTimeline = doc.clips.length > 0 || doc.overlays.length > 0;
  if (hasTimeline && generatedPreview) setGeneratedPreview(null);
  if (!hasTimeline && running && !running.sceneId && running.id !== generatedPreview) setGeneratedPreview(running.id);
  const viewGenerated = !hasTimeline && !!latest?.url && (!doc.enabled || latest.id === generatedPreview);
  const empty = !hasTimeline && !viewGenerated;
  const total = viewGenerated ? latest?.durationSec ?? latest?.expectedDurationSec ?? 15 : editDuration(preview ?? doc);
  const overlay = doc.overlays.find((o) => o.id === selected);
  const clip = doc.clips.find((c) => c.id === selected);
  const asset = clip ? doc.assets.find((a) => a.id === clip.assetId) : undefined;
  if (selected && !clip && !overlay) setSelected(null);
  if (time > total || (empty && time !== 0)) setTime(empty ? 0 : total);
  if (playing && empty) setPlaying(false);

  const reportError = useCallback((message: string) => { setError(message); setPlaying(false); }, []);
  useEffect(() => { if (viewGenerated && !playing) generatedVideo.current?.pause(); }, [viewGenerated, playing]);

  useEffect(() => {
    if (!running && !agent.busy) return;
    const timer = setInterval(() => router.refresh(), 1200);
    return () => clearInterval(timer);
  }, [running, agent.busy, router]);
  useEffect(() => {
    if (!dirty && !saving && !working) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, saving, working]);
  useEffect(() => {
    if (!playing) return;
    let frame = 0, last: number | null = null, shown = -Infinity;
    const tick = (now: number) => {
      const delta = last === null ? 0 : Math.min((now - last) / 1000, 0.2);
      last = now;
      playbackTime.current = viewGenerated && generatedVideo.current ? generatedVideo.current.currentTime : Math.min(total, playbackTime.current + delta);
      // The export is 30 fps: repainting the whole studio faster than that only burns the CPU the video decoders need.
      if (now - shown >= 33 || playbackTime.current >= total) { shown = now; setTime(playbackTime.current); }
      if (playbackTime.current >= total) { setPlaying(false); return; }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, total, viewGenerated]);

  function checkpoint(from = doc) { setHistory((h) => JSON.stringify(h.at(-1)) === JSON.stringify(from) ? h : [...h.slice(-39), from]); setFuture([]); historyGroup.current = null; }
  function change(update: (d: EditDocument) => EditDocument, options: { from?: EditDocument; group?: string; keepPlaying?: boolean } = {}) {
    if (locked) return false;
    const { from = doc, group: key, keepPlaying } = options;
    let updated: EditDocument;
    try { updated = update(from); }
    catch (e) { reportError(e instanceof Error ? e.message : translate("The operation could not be completed.")); return false; }
    if (updated === from || JSON.stringify(updated) === (from === doc ? serialized : JSON.stringify(from))) return false;
    const next = fitChangedTimeline(from, updated);
    if (editDuration(next) > 7200) { reportError(translate("The edit exceeds two hours.")); return false; }
    if (next.clips.length > MAX_EDIT_CLIPS || next.overlays.length > MAX_EDIT_OVERLAYS) {
      reportError(translate("A project can contain up to 500 clips and 3,000 text items, including subtitles."));
      return false;
    }
    if (!keepPlaying) setPlaying(false);
    if (!key || historyGroup.current !== key) checkpoint(from);
    if (key) {
      historyGroup.current = key;
      if (historyTimer.current) clearTimeout(historyTimer.current);
      historyTimer.current = setTimeout(() => { historyGroup.current = null; }, 800);
    }
    setDoc((current) => ({ ...next, revision: current.revision, enabled: true })); setError(null); setSaveError(null); setNotice(null);
    return true;
  }
  function patchOverlay(id: string, patch: Partial<EditOverlay>) {
    change((d) => ({ ...d, overlays: d.overlays.map((o) => o.id === id ? { ...o, ...patch } : o) }), { group: `${id}:${Object.keys(patch).join()}` });
  }
  /** Transition and camera move for the selected clip or for every picture clip (the first, and pieces that continue a shot, stay cuts). */
  function applyEffects(scope: 'selected' | 'all', request: Omit<EffectsRequest, 'clipIds'>) {
    if (scope === "selected" && !clip) return;
    change((d) => applyClipEffects(d, { ...request, clipIds: scope === 'selected' && selected ? [selected] : undefined }, magnetic).doc);
  }
  function setItemDuration(item: EditClip | EditOverlay, duration: number) {
    change((d) => trimItem(d, item.id, "out", duration - item.duration, magnetic), { group: `${item.id}:duration` });
  }
  function setItemStart(id: string, start: number) {
    const base = withTracks(doc);
    const item = base.clips.find((c) => c.id === id) ?? base.overlays.find((o) => o.id === id);
    if (!item) return;
    const next = moveItem(base, id, { start, track: item.track ?? 0, at: start }, magnetic);
    const moved = next.clips.find((c) => c.id === id) ?? next.overlays.find((o) => o.id === id);
    if (!moved || moved.start === item.start) return;
    if (!change(() => next, { group: `${id}:start` })) return;
    seek(moved.start, editDuration(next));
  }
  function setClipIn(offset: number) {
    if (!clip || !asset) return;
    const remaining = Math.max(0.04, (asset.duration - offset) / clipSpeed(clip));
    change((d) => {
      const trimmed = remaining < clip.duration ? trimItem(d, clip.id, "out", remaining - clip.duration, magnetic) : d;
      return { ...trimmed, clips: trimmed.clips.map((c) => c.id === clip.id ? { ...c, in: offset } : c) };
    }, { group: `${clip.id}:in` });
  }
  function patchClip(patch: Partial<EditClip>) {
    if (!clip) return;
    change((d) => ({ ...d, clips: d.clips.map((c) => c.id === clip.id ? { ...c, ...patch } : c) }), {
      group: `${clip.id}:${Object.keys(patch).join()}`, keepPlaying: patch.volume !== undefined,
    });
  }
  function accept(saved: EditDocument, sent?: EditDocument) {
    ownRevision.current = saved.revision;
    setDoc((current) => sent ? mergeSavedEdit(current, sent, saved) : saved);
    setBaseline(JSON.stringify(saved)); setRemoteRevision(saved.revision); setSaveError(null);
  }
  async function save(current = doc, details = { title: title.trim(), format }): Promise<EditDocument | null> {
    while (savePromise.current) { try { await savePromise.current; } catch { /* The preceding save reports its own error. */ } }
    const blank = current.overlays.find((o) => !o.text.trim());
    if (!details.title || blank) {
      if (blank) { setSelected(blank.id); seek(blank.start); openInspector(); }
      setSaveError(translate("Complete the title and empty texts before saving."));
      return null;
    }
    const sent = { ...current, revision: Math.max(current.revision, ownRevision.current) };
    setSaving(true);
    const task = saveEditAction(project.id, sent, details);
    savePromise.current = task;
    try {
      const result = await task;
      if (!result.ok) { setSaveError(result.error); router.refresh(); return null; }
      accept(result.edit, sent); setSavedDetails(details); return result.edit;
    } catch (e) { setSaveError(e instanceof Error ? e.message : translate("It couldn't be kept, try again.")); return null; }
    finally { if (savePromise.current === task) savePromise.current = null; setSaving(false); }
  }
  const autoSave = useEffectEvent(() => { void save(); });
  useEffect(() => {
    if (!dirty || locked || saving || interacting || preview || saveError || !title.trim() || doc.overlays.some((o) => !o.text.trim()) || remoteRevision > doc.revision) return;
    const timer = setTimeout(() => autoSave(), 900);
    return () => clearTimeout(timer);
  }, [doc, dirty, locked, saving, interacting, preview, saveError, title, format, remoteRevision]);
  async function perform(label: string, run: () => Promise<void>) {
    setWorking(label); setPlaying(false); setError(null); setNotice(null);
    try { await run(); } catch (e) { setError(e instanceof Error ? e.message : translate("The operation could not be completed.")); }
    finally { setWorking(null); router.refresh(); }
  }
  function addAsset(target: EditAsset, current = doc, at?: number): EditDocument {
    if (target.kind === "document") return current;
    const end = target.kind === "audio"
      ? Math.max(0, ...current.clips.filter((c) => current.assets.find((a) => a.id === c.assetId)?.kind === "audio").map((c) => c.start + c.duration))
      : pictureEnd(current);
    const defaults = target.kind === "audio" ? musicClipDefaults(current, target, Math.max(0, at ?? end)) : null;
    const duration = defaults?.duration ?? (target.kind === "image" ? 5 : target.duration);
    const start = Math.max(0, at ?? end);
    const newClip: EditClip = { id: crypto.randomUUID(), assetId: target.id, start: round(start), in: 0, duration, volume: defaults?.volume ?? 1, fit: "contain", transition: "cut", motion: "none" };
    return { ...current, enabled: true, duration: Math.max(current.clips.length || current.overlays.length ? current.duration : 0.1, start + duration), clips: [...current.clips, newClip] };
  }
  async function upload(files: File[], asReference = referenceOnly) {
    await perform(translate("Importing files…"), async () => {
      if ((dirty || saving) && !(await save())) return;
      let importFormat = format;
      let latest: EditDocument | null = null;
      const guides: EditAsset[] = [];
      const failures: string[] = [];
      let placed = false;
      // Every file shows up in the library at once, with its own progress, until the server has it.
      const queued = files.map((file) => ({ key: crypto.randomUUID(), name: file.name, progress: 0, kind: uploadKind(file), preview: /^(image|video)\//.test(file.type) ? URL.createObjectURL(file) : null }));
      if (!asReference) { setUploads((u) => [...u, ...queued]); openPanel("media"); }
      try {
        for (const [index, file] of files.entries()) {
          const slot = queued[index];
          setWorking(translate("Importing {0} of {1} · {2}", index + 1, files.length, file.name));
          const form = new FormData();
          form.set("file", file);
          let imported: EditDocument;
          try {
            const { ok, data } = await postWithProgress(`/api/projects/${project.id}/media`, form, (progress) => setUploads((u) => u.map((f) => f.key === slot.key ? { ...f, progress } : f)));
            if (!ok || !data.edit) throw new Error(data.error ?? translate("You couldn't import the file."));
            imported = data.edit;
          } catch (error) {
            failures.push(`${file.name}: ${error instanceof Error ? error.message : translate("You couldn't import the file.")}`);
            continue;
          } finally {
            setUploads((u) => u.filter((f) => f.key !== slot.key));
          }
          accept(imported);
          latest = imported;
          const target = imported.assets.at(-1)!;
          if (asReference) { guides.push(target); continue; }
          if (target.kind === "document") continue;
          const inferred = !imported.clips.length && !imported.overlays.length && target.kind === "video" ? target.width > target.height ? "horizontal" : "vertical" : importFormat;
          importFormat = inferred;
          setFormat(inferred);
          const next = addAsset(target, imported);
          if (editDuration(next) > 7200 || next.clips.length > MAX_EDIT_CLIPS) {
            failures.push(`${file.name}: ${next.clips.length > MAX_EDIT_CLIPS ? translate("A project can contain up to 500 clips and 3,000 text items, including subtitles.") : translate("The edit exceeds two hours.")}`);
            continue;
          }
          checkpoint(imported);
          setDoc(next);
          if (!(await save(next, { title: title.trim(), format: inferred }))) return;
          const newClip = next.clips.at(-1)!;
          setSelected(newClip.id);
          setTime(newClip.start);
          placed = true;
        }
      } finally {
        const keys = new Set(queued.map((file) => file.key));
        setUploads((u) => u.filter((file) => !keys.has(file.key)));
        for (const file of queued) if (file.preview) URL.revokeObjectURL(file.preview);
      }
      if (failures.length) {
        const summary = latest ? translate("Some files could not be imported.") : translate("No files were imported.");
        setError(`${summary}\n${failures.join("\n")}`);
      }
      if (asReference && latest && guides.length) {
        const added = guides.map((asset) => fileReference(asset));
        const withReferences = { ...latest, references: [...latest.references, ...added] };
        // In the editor's state first: a save merges into what is on screen, which would otherwise drop them.
        checkpoint(latest);
        setDoc(withReferences);
        const saved = await save(withReferences);
        if (!saved) return;
        const unread = await readReferenceScripts(saved, added.map((r) => r.id));
        openPanel("brand");
        setNotice(translate("{0}. Choose which guide each: visual style, script, brand or product. {1}", added.length === 1 ? translate("Reference added") : translate("{0} added references", added.length), unread ? translate(" You could not read the {0} script; try again from your card.", unread) : ""));
        return;
      }
      if (placed) {
        if (wide) setInspectorOpen(true);
        else if (!failures.length) setLibraryOpen(false);
      }
      if (!failures.length) setNotice(translate("Imported files. Select a clip to cut it or add subtitles."));
    });
  }
  /**
   * Reads the script of video and audio references that guide a script: transcribes their sound and keeps
   * it as the reference's text, which is what the assistant follows. Returns how many could not be read.
   */
  async function readReferenceScripts(current: EditDocument, ids: string[]): Promise<number> {
    let next = current, failed = 0;
    for (const id of ids) {
      const reference = next.references.find((r) => r.id === id);
      const asset = reference && next.assets.find((a) => a.id === reference.assetId);
      if (!reference || !asset || !needsTranscript(reference, asset)) continue;
      setWorking(translate("Reading the \"{0}\" script... The first time the local model is downloaded.", reference.title));
      try {
        const response = await fetch(`/api/projects/${project.id}/analysis`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ assetId: asset.id, operation: "transcribe" }) });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        const content = transcriptText(result.captions ?? []) || translate("No recognizable voice: guide yourself by your rhythm and your on-screen texts.");
        next = { ...next, references: next.references.map((r) => r.id === id ? { ...r, content } : r) };
      } catch { failed++; }
    }
    if (next !== current) {
      setDoc(next);
      if (!(await save(next))) return ids.length;
    }
    return failed;
  }
  function transcribeReference(id: string) {
    void perform(translate("Reading the reference script…"), async () => {
      if ((dirty || saving) && !(await save())) return;
      if (await readReferenceScripts(doc, [id])) throw new Error(translate("The script of this reference could not be read."));
      setNotice(translate("Read script. The assistant will use it as a guide, with his own words."));
    });
  }
  function addText(kind: "text" | "caption" = "text", text?: string, style?: Partial<EditOverlay>) {
    const start = time >= total ? Math.max(0, total - 5) : Math.min(time, Math.max(0, total - 0.04));
    const duration = empty ? 5 : Math.max(0.04, Math.min(5, total - start));
    const o = { ...newOverlay(text ?? (kind === "caption" ? translate("Write the subtitle") : translate("Your story starts here")), start, duration, kind), ...style };
    if (change((d) => ({ ...d, duration: !hasTimeline ? Math.max(0.1, o.start + o.duration) : d.duration, overlays: [...d.overlays, o] }))) {
      setTime(start); setSelected(o.id); openInspector();
    }
  }
  function useRenderedVideo() {
    void perform(translate("Opening the video generated…"), async () => {
      const current = dirty || saving ? await save() : doc;
      if (!current) return;
      const result = await loadRenderedVideoAction(project.id);
      if (!result.ok) throw new Error(result.error);
      const added = result.edit.clips.find((c) => !current.clips.some((prior) => prior.id === c.id));
      if (added) checkpoint(current);
      accept(result.edit);
      setSelected(added?.id ?? null); setTime(added?.start ?? 0);
    });
  }
  async function analyze(operation: "transcribe" | "silences" | "beats", targetId = selected) {
    const clip = doc.clips.find((c) => c.id === targetId);
    const asset = clip ? doc.assets.find((a) => a.id === clip.assetId) : undefined;
    if (!asset || !clip) return;
    await perform(operation === "transcribe" ? "Transcribiendo el audio. La primera vez se descarga el modelo local…" : operation === "silences" ? "Detectando silencios…" : "Detectando el ritmo…", async () => {
      const response = await fetch(`/api/projects/${project.id}/analysis`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ assetId: asset.id, operation }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      if (operation === "transcribe") {
        const targets = doc.clips.filter((c) => c.assetId === asset.id);
        // With word timings the subtitles follow the words that are in the montage, also after cutting phrases.
        const captions = result.words ? montageCaptions(doc, asset.id, result.words, doc.overlays.find((o) => o.kind === "caption")) : captionsForClips(result.captions, targets);
        if (!captions.length) throw new Error(translate("No voice has been recognized in this audio."));
        if (!change((d) => ({ ...d, overlays: replaceSourceCaptions(d, asset.id, captions) }))) return;
        openPanel("captions"); setNotice(translate("{0} synchronized subtitles. You can already correct them in the transcript.", captions.length));
      } else if (operation === "silences") {
        const ranges = keptRanges(result.log, clip.in, sourceSpan(clip));
        if (!ranges.length) throw new Error(translate("The complete clip was detected as silence. Adjust the cut manually."));
        const next = rippleSilences(doc, clip, ranges);
        if (next === doc) throw new Error(translate("There are no silences to remove in this clip."));
        const removed = editDuration(doc) - editDuration(next);
        if (!change(() => next)) return;
        setSelected(clip.id);
        setTime(Math.min(clip.start, editDuration(next))); setNotice(translate("{0} s of deleted silences. All tracks retain synchronization.", removed.toFixed(2)));
      } else {
        const synced = syncMusic(doc, clip, result.beats, result.bpm);
        const ms = (n: number) => `${Math.round(n * 1000)} ms`;
        change(() => synced.doc);
        setNotice(synced.mode === "shift"
          ? translate("Music aligned to the cuts ({0} BPM): mean distance to the beat from {1} to {2}. {3} The voice and subtitles have not moved.", Math.round(synced.bpm), ms(synced.before), ms(synced.after), synced.ducked ? translate(" Volume down to 22% for voice to be heard.") : "")
          : translate("Chance-adjusted cuts ({0} BPM). Check the synchronization of the texts.", Math.round(synced.bpm)));
      }
    });
  }
  function removeSelected() {
    if (!selected) return;
    change((d) => removeItems(d, [selected], magnetic)); setSelected(null);
  }
  function restoreEdit(snapshot: EditDocument) {
    historyGroup.current = null;
    setPlaying(false); setSaveError(null); setError(null); setNotice(null);
    setDoc({ ...snapshot, revision: doc.revision, assets: doc.assets });
  }
  function undo() {
    if (locked || !history.length) return;
    setFuture((f) => [...f, doc]); restoreEdit(history.at(-1)!); setHistory((h) => h.slice(0, -1));
  }
  function redo() {
    if (locked || !future.length) return;
    setHistory((h) => [...h, doc]); restoreEdit(future.at(-1)!); setFuture((f) => f.slice(0, -1));
  }
  function seek(to: number, limit = total) {
    const target = Math.max(0, Math.min(limit, to));
    setPlaying(false); setTime(target);
    if (viewGenerated && generatedVideo.current) { generatedVideo.current.pause(); generatedVideo.current.currentTime = target; }
  }
  const handleFocusScene = useCallback((index: number, estimatedSpan?: { start: number; duration: number }, force = true) => {
    const sceneNum = index + 1;
    let start = estimatedSpan?.start ?? 0;
    let end = start + (estimatedSpan?.duration ?? 0);

    if (doc.clips.length > 0) {
      const byName = new RegExp(`^(?:Scene|Escena|Voiceover|Locución)\\s+${sceneNum}\\b`, "i");
      const byContext = new RegExp(`\\b(?:Scene|Escena)\\s+${sceneNum}\\b`, "i");
      const matchingClips = doc.clips.filter((c) => {
        const asset = doc.assets.find((a) => a.id === c.assetId);
        return asset && (byName.test(asset.name) || byContext.test(asset.context));
      });
      if (matchingClips.length > 0) {
        start = Math.min(...matchingClips.map((c) => c.start));
        end = Math.max(...matchingClips.map((c) => c.start + c.duration));
      }
    }

    const safeStart = Number.isFinite(start) ? Math.max(0, start) : 0;
    const safeEnd = Number.isFinite(end) ? Math.max(safeStart, end) : safeStart;

    if (!force && time >= safeStart && (safeEnd <= safeStart || time < safeEnd)) {
      return;
    }

    seek(safeStart);
  }, [doc.clips, doc.assets, time, total, viewGenerated]);
  function togglePlay() {
    if (empty || preview || interacting) return;
    if (viewGenerated && generatedVideo.current) {
      const video = generatedVideo.current;
      if (video.ended || time >= total) video.currentTime = 0;
      if (video.paused) void video.play().catch((e) => { if (e.name !== "AbortError") reportError(translate("The video could not be played.")); });
      else video.pause();
      return;
    }
    if (!playing) {
      playbackTime.current = time >= total ? 0 : time;
      setTime(playbackTime.current);
    }
    setPlaying(!playing);
  }
  const topFirst = useMemo(() => layeredClips(doc).reverse(), [doc]);
  const underCursor = !selected ? topFirst.filter((c) => c.start <= time && time < c.start + c.duration) : [];
  const splitTarget = clip ?? underCursor.find((c) => doc.assets.find((a) => a.id === c.assetId)?.kind !== "audio") ?? underCursor[0];
  function splitSelected() {
    if (!splitTarget || locked) return;
    const parts = splitClip(splitTarget, time);
    if (parts.length === 1) return;
    if (change((d) => ({ ...d, clips: d.clips.flatMap((c) => c.id === splitTarget.id ? parts : [c]) }))) setSelected(parts[1].id);
  }
  function duplicateSelected() {
    if (locked || (!clip && !overlay)) return;
    const id = crypto.randomUUID();
    if (overlay) {
      if (!change((d) => ({ ...d, overlays: [...d.overlays, { ...overlay, id, x: Math.min(100 - overlay.width, overlay.x + 2), y: Math.min(90, overlay.y + 2) }] }))) return;
    } else if (clip && clip.start + clip.duration * 2 <= 7200) {
      // The copy goes right after the original on its track; what follows there moves along to make room.
      const end = round(clip.start + clip.duration);
      if (!change((d) => {
        const base = withTracks(d);
        const track = base.clips.find((c) => c.id === clip.id)?.track ?? 0;
        return moveItem({ ...base, clips: [...base.clips, { ...clip, id, start: end, track }] }, id, { start: end, track, at: end, push: true }, magnetic);
      })) return;
      seek(clip.start + clip.duration);
    } else { reportError(translate("The edit exceeds two hours.")); return; }
    setSelected(id);
  }
  function exportVideo() {
    if (locked || running) return;
    if (!doc.clips.length && !doc.overlays.length) { goToScript(); return; }
    setExportError(null); setExportOpen(true);
  }
  function launchExport(quality: "draft" | "looks" | "delivery", target: ExportTarget | null) {
    void perform(translate("Preparing for export…"), async () => {
      if (!(await save())) { setExportError(translate("The changes could not be saved. Check the title and text of the assembly.")); return; }
      const result = await startVideoAction(project.id, { quality, format, source: "montage", ...target });
      if (!result.ok) { setExportError(result.error); return; }
      if ("videoId" in result) setLaunchedRun(result.videoId);
      setExportOpen(false);
      setNotice(target ? translate("Your video is being exported. At the end it will be stored in {0}.", target.saveTo) : translate("Your video is being exported. You can continue to review the assembly."));
    });
  }
  async function flushChanges() {
    const saveDraft = saveScript.current;
    if ((dirty || saving) && !(await save())) return false;
    if (scriptDirty && !(await saveDraft?.())) {
      openPanel("script");
      if (running) setError(translate("Wait until the current operation is over."));
      return false;
    }
    return true;
  }
  function saveAll() {
    if (locked) return;
    if (scriptDirty) void perform(translate("Saving…"), async () => { await flushChanges(); });
    else if (dirty) void save();
  }
  const saveShortcut = useEffectEvent(saveAll);
  const onShortcut = useEffectEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || shortcutsOpen || exportOpen || undoAsk || document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="combobox"][aria-expanded="true"]')) return;
    // A key can also arrive with the window or the document as its target, which have no closest().
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest('video[controls], audio[controls], [role="listbox"]')) return;
    const typing = !!target?.closest('input, textarea, select, [contenteditable="true"], [role="combobox"], [role="slider"]');
    const command = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (preview || (interacting && !typing)) { e.preventDefault(); return; }
    if (command && key === "s") {
      e.preventDefault();
      if (locked || e.repeat) return;
      if (target instanceof HTMLElement && target.isContentEditable) target.blur();
      setTimeout(() => saveShortcut(), 0);
      return;
    }
    if (command && (key === "o" || (e.shiftKey && key === "e"))) {
      e.preventDefault();
      if (typing && target instanceof HTMLElement) target.blur();
      if (key === "o") openImport(); else exportVideo();
      return;
    }
    if (typing) return;
    if (command && key === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (command && key === "y") { e.preventDefault(); redo(); return; }
    if (command && key === "b") { e.preventDefault(); splitSelected(); return; }
    if (command && key === "d") { e.preventDefault(); duplicateSelected(); return; }
    if (command || e.altKey) return;
    if (e.code === "Space" && (!target?.closest('button, [role="button"], [role="tab"]') || target?.closest('[data-editor-overlay], .pro-timeline-clip'))) { e.preventDefault(); if (!e.repeat) togglePlay(); }
    else if (e.key === "Delete" || e.key === "Backspace") { if (selected && !locked) { e.preventDefault(); removeSelected(); } }
    else if (e.key === "Escape") {
      if (focusMode) setFocusMode(false);
      else if (!roomy && rightOpen) dismissSide();
      else if (!wide && showLibrary) dismissTools();
      else { setSelected(null); setPlaying(false); }
    }
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); seek(time + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 1 : 1 / 30)); }
    else if (e.key === "Home" || e.key === "End") { e.preventDefault(); seek(e.key === "Home" ? 0 : total); }
    else if (e.key === "?") { e.preventDefault(); setShortcutsOpen(true); }
    else if (key === "f") { e.preventDefault(); if (!e.repeat) setFocusMode((f) => !f); }
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onShortcut(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
  function selectElement(id: string | null, moveCursor = true) {
    setSelected(id); setPlaying(false);
    if (id) {
      if (roomy && (wide || !showLibrary)) setInspectorOpen(true);
      const element = doc.clips.find((c) => c.id === id) ?? doc.overlays.find((o) => o.id === id);
      if (element && moveCursor) setTime(element.start);
    }
  }
  function choosePanel(next: LibraryPanel) {
    if (panel === next && showLibrary) setLibraryOpen(false);
    else openPanel(next);
  }
  function dismissTools() {
    setLibraryOpen(false);
    toolRailRef.current?.querySelector<HTMLButtonElement>(`[data-tool="${panel}"]`)?.focus();
  }
  function openPanel(next: LibraryPanel) {
    setFocusMode(false);
    setPanel(next);
    setLibraryOpen(true);
    if (!wide) closeSide();
  }
  function openAssistant() {
    setFocusMode(false);
    setInspectorOpen(false);
    setAssistantOpen(true);
    if (!wide) setLibraryOpen(false);
  }
  function openInspector() {
    setFocusMode(false);
    setInspectorOpen(true);
    if (!wide) setLibraryOpen(false);
  }
  function closeSide() {
    setAssistantOpen(false);
    setInspectorOpen(false);
  }
  function dismissSide() {
    closeSide();
    assistantButtonRef.current?.focus();
  }
  function openImport(asReference = false, audioOnly = false) {
    if (locked) return;
    setReferenceOnly(asReference);
    if (uploadRef.current) {
      uploadRef.current.accept = audioOnly ? 'audio/*' : 'video/*,audio/*,image/png,image/jpeg,image/webp,.txt,.md,.json,.csv';
      uploadRef.current.click();
    }
  }
  /**
   * Adds a library file at `at`; dropped on a track of its kind, it goes on that track (where it fits, as a move would).
   * `base` is the document the clip goes into: the one on screen, or the one the server just returned when the
   * file joined the project a moment ago (the one on screen does not have that file yet, nor its revision).
   */
  function placeAsset(target: EditAsset, at?: number, lane?: { kind: TimelineKind; track: number; at: number } | null, base = doc) {
    if (locked) return;
    if (target.kind === 'document') { openPanel("brand"); return; }
    if (base.references.some((r) => r.assetId === target.id)) { reportError(translate("The references are not placed in the timeline. Remove one to use your file as material.")); return; }
    let next = addAsset(target, withTracks(base), at);
    const id = next.clips.at(-1)!.id;
    if (lane && lane.kind === assetLane(target)) next = moveItem(next, id, { start: at ?? 0, track: lane.track, at: lane.at }, magnetic);
    next = withTracks(next);
    if (editDuration(next) > 7200) { reportError(translate("The edit exceeds two hours.")); return; }
    // Undo goes back to `base`, so the file stays in the library when only its clip is undone.
    if (!change(() => next, { from: base })) return;
    const placed = next.clips.find((c) => c.id === id)!;
    setSelected(id); setTime(placed.start); setPlaying(false);
    if (roomy && (wide || !showLibrary)) setInspectorOpen(true);
  }
  function beginInteraction() { setInteracting(true); setPlaying(false); }
  function endInteraction() { setInteracting(false); }
  async function runWithChanges(action: () => Promise<void>) {
    if (locked) return;
    await perform(translate("Preparing your changes…"), async () => {
      if (await flushChanges()) await action();
    });
  }
  function sendMessage() {
    if (!prompt.trim() || locked) return;
    void runWithChanges(async () => {
      // The mode and the selected element are for the model; the chat shows only what the user wrote.
      const mode = doc.clips.length || doc.overlays.length ? translate("Editable timeline") : translate("Script and generation");
      const result = await sendAgentMessageAction(project.id, prompt, selected ? `${mode} · sobre el elemento ${selected}` : mode);
      if (!result.ok) throw new Error(result.error);
      setPrompt('');
    });
  }
  async function undoAssistant(messageId: string, edited: boolean, confirmed = false) {
    if (agent.busy || working) return;
    // The app's own dialog: native confirm() is not available in every desktop webview.
    if ((edited || dirty || saving) && !confirmed) { setUndoAsk(messageId); return; }
    void perform('Deshaciendo los cambios del asistente…', async () => {
      if ((dirty || saving) && !(await save())) return;
      const result = await undoAgentTurnAction(project.id, messageId, edited);
      if (!result.ok) throw new Error(result.error);
    });
  }
  /** The system share sheet with the exported MP4 itself; where the window has none, it falls back to saving the file. */
  async function shareLatest() {
    if (!latest?.url) return;
    const name = `${title.trim() || "VideoGen"}.mp4`;
    try {
      if (typeof navigator.share === "function" && typeof navigator.canShare === "function") {
        const blob = await fetch(latest.url).then((r) => { if (!r.ok) throw new Error(); return r.blob(); });
        const file = new File([blob], name, { type: "video/mp4" });
        if (navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: title.trim() }); return; }
      }
      await saveVideo(`${latest.url}&download=1`, name);
      setNotice(translate("This team does not offer to share directly: the MP4 has been saved for you to send."));
    } catch (e) {
      // Closing the share sheet is not an error.
      if (!(e instanceof DOMException && e.name === "AbortError")) setError(translate("You couldn't share the video."));
    }
  }
  /** Takes an unused file out of the project. Resolves to what went wrong, or null. */
  async function removeAsset(id: string): Promise<string | null> {
    if (locked) return translate("Wait until the current operation is over.");
    let problem: string | null = null;
    await perform(translate("Removing file…"), async () => {
      if ((dirty || saving) && !(await save())) { problem = translate("Save the changes before removing files."); return; }
      const result = await removeAssetAction(project.id, id).catch(() => ({ ok: false as const, error: translate("You couldn't remove the file.") }));
      if (!result.ok) { problem = result.error; return; }
      const usable = (d: EditDocument) => !d.clips.some((c) => c.assetId === id) && !d.references.some((r) => r.assetId === id);
      setHistory((h) => h.filter(usable)); setFuture((f) => f.filter(usable));
      accept(result.edit);
      setNotice(translate("File removed from the library."));
    });
    return problem;
  }
  async function handleAddGlobalAsset(globalAssetId: string) {
    if (locked) return;
    // The server adds the file to the saved project: pending changes go first so its answer does not replace them.
    await perform(translate("Importing files…"), async () => {
      if ((dirty || saving) && !(await save())) return;
      const result = await addGlobalAssetToProjectAction(project.id, globalAssetId);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      accept(result.edit);
      // On the document that already has the file: the one drawn in this render is older.
      placeAsset(result.asset, undefined, null, result.edit);
      setNotice(translate("\"{0}\" added from the global library.", result.asset.name));
    });
  }
  /** Another voice for the whole video, in one step: the server says every narration again and re-times the montage around it. */
  async function changeVoice(voiceId: string): Promise<string | null> {
    let problem: string | null = null;
    await perform(translate("Changing the voice of the whole video…"), async () => {
      try {
        if ((dirty || saving) && !(await save())) throw new Error(translate("Save the changes before changing the voice."));
        const result = await changeVoiceAction(project.id, voiceId);
        if (!result.ok) throw new Error(result.error);
        if (result.edit) { checkpoint(); accept(result.edit); }
        setNotice([result.message, ...result.notes].join(" "));
      } catch (e) {
        problem = e instanceof Error ? e.message : translate("The voice could not be changed.");
        throw e;
      }
    });
    return problem;
  }
  /** Music made with AI from a description: under the whole montage (in place of the music there), or the script's music when there is no montage yet. */
  async function createMusic(description: string): Promise<{ name: string } | { error: string }> {
    let outcome: { name: string } | { error: string } = { error: translate("The music could not be created.") };
    await perform(translate("Creating the music with AI…"), async () => {
      try {
        if ((dirty || saving) && !(await save())) throw new Error(translate("Save the changes before adding music."));
        // A script without a montage keeps it as its music; anything else gets it on the timeline.
        const result = await createMusicAction(project.id, description, doc.clips.length > 0 || !project.scenes.length);
        if (!result.ok) throw new Error(result.error);
        if (result.edit) {
          checkpoint(); accept(result.edit);
          if (result.clipId) {
            setSelected(result.clipId);
            if (roomy && (wide || !showLibrary)) setInspectorOpen(true);
          }
        }
        setNotice(result.message);
        outcome = { name: result.name };
      } catch (e) {
        outcome = { error: e instanceof Error ? e.message : translate("The music could not be created.") };
        throw e;
      }
    });
    return outcome;
  }
  const studioAudio: StudioAudio = { changeVoice, createMusic, musicSeconds: doc.clips.length ? pictureEnd(doc) || editDuration(doc) : project.targetDurationSec, hasMusic: !!musicBed(doc), musicAi: project.musicAi };
  function goToScript() { setScriptTab("scenes"); openPanel("script"); }
  function navigate(e: React.MouseEvent, href: string) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (!dirty && !scriptDirty && !saving && !working) return;
    e.preventDefault(); e.stopPropagation();
    if (locked) { setError(translate("Wait for the current changes to finish before leaving.")); return; }
    void perform(translate("Saving before you go out…"), async () => { if (await flushChanges()) router.push(href); });
  }
  const activePanel = LIBRARY_PANELS.find((p) => p.id === panel)!;
  const canSplit = !!splitTarget && time - splitTarget.start >= 0.04 && splitTarget.duration - (time - splitTarget.start) >= 0.04;
  const hasScript = project.scenes.length > 0;
  const conflict = dirty && remoteRevision > doc.revision;
  const failedRun = renders[0]?.status === "error" && renders[0].id !== dismissedRun ? renders[0] : null;
  // The export launched here has finished: say once where it was saved, or why the copy outside the project failed.
  const finishedRun = launchedRun ? project.videos.find((v) => v.id === launchedRun && ["done", "error", "cancelled"].includes(v.status)) : undefined;
  if (finishedRun) {
    setLaunchedRun(null);
    if (finishedRun.status === "done") {
      if (finishedRun.error) setError(finishedRun.error);
      else setNotice(finishedRun.savedPath ? translate("Video saved to {0}", finishedRun.savedPath) : translate("Video ready. Download the MP4 from Share."));
    }
  }
  if (cancellingRun && running?.id !== cancellingRun) {
    setCancellingRun(null);
    if (renders.some((video) => video.id === cancellingRun && video.status === "cancelled")) {
      setNotice(translate("Export cancelled."));
    }
  }
  const message = error || saveError || failedRun?.error || notice;
  const rightOpen = !focusMode && (assistantOpen || inspectorOpen);
  // The passes: one line above the chat (where the project is) and, while the agent is not working, the next
  // step right above the message box (what to press now). Both read the same project state.
  const passProps = { projectId: project.id, passes: project.passes, hasMontage: hasTimeline, busy: agent.busy, disabled: !!working, flush: flushChanges, onRestored: (edit: EditDocument) => { checkpoint(); accept(edit); setSelected(null); } };
  const nextStep = passesShown(project.passes, hasTimeline) && !agent.busy
    ? <PassesNow {...passProps} onExport={exportVideo} onAsk={(text) => { setPrompt(text); setTimeout(() => document.querySelector<HTMLTextAreaElement>('.unified-agent textarea')?.focus(), 0); }} />
    : undefined;
  const renderLibrary = (targetPanel: LibraryPanel) => <WorkspaceLibrary projectId={project.id} panel={targetPanel} uploads={uploads} onRemoveAsset={removeAsset} onAddGlobalAsset={handleAddGlobalAsset} doc={doc} selected={selected} disabled={locked} agent={agent} prompt={prompt} onPrompt={setPrompt} onSend={sendMessage} onUndo={(id, edited) => void undoAssistant(id, edited)} onEffects={applyEffects} onImport={openImport} onAddAsset={placeAsset} onAddText={(text, style) => addText('text', text, style)} onSelect={(id) => selectElement(id)} onAnalyze={(operation, id) => void analyze(operation, id)} onImportCaptions={() => subtitleRef.current?.click()} onReference={(r) => change((d) => ({ ...d, references: [...d.references, r] }))} onRemoveReference={(id) => change((d) => ({ ...d, references: d.references.filter((r) => r.id !== id) }))} onUpdateReference={(id, update) => change((d) => ({ ...d, references: d.references.map((r) => r.id === id ? update(r) : r) }))} onTranscribeReference={transcribeReference} onUseReference={(text) => { setPrompt(text); openAssistant(); }} time={time} onSeek={seek} onEditDoc={(update) => change(update)} audio={studioAudio} />;

  return <div data-panel={panel} data-library-open={!focusMode && showLibrary} data-right-open={rightOpen} data-library-auto={libraryOpen === null} data-side-auto={assistantChoice === null && !inspectorOpen} className={`pro-studio ${focusMode ? 'is-focused' : ''}`}
    onClickCapture={(e) => {
      const href = e.target instanceof Element ? e.target.closest("a")?.getAttribute("href") : undefined;
      if (href === "/" || href === "/library" || href === "/settings" || href === `/projects/${project.id}/results`) navigate(e, href);
    }}
    onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); if (!locked) setDragFiles(true); } }}
    onDragLeave={(e) => { const r = e.currentTarget.getBoundingClientRect(); if (e.clientX <= r.left || e.clientX >= r.right || e.clientY <= r.top || e.clientY >= r.bottom) setDragFiles(false); }}
    onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); setDragFiles(false); if (!locked) void upload(Array.from(e.dataTransfer.files), false); } }}>
    <input ref={uploadRef} type="file" multiple accept="video/*,audio/*,image/png,image/jpeg,image/webp,.txt,.md,.json,.csv" className="hidden" aria-label={translate("Import Project Files")} onChange={(e) => { const files = Array.from(e.target.files ?? []); e.target.value = ''; if (files.length) void upload(files); }} />
    <input ref={subtitleRef} type="file" accept=".srt,.vtt" className="hidden" aria-label={translate("Import subtitles")} onChange={(e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (file) void perform(translate("Importing subtitles…"), async () => {
        const captions = parseSubtitles(await file.text());
        if (!change((d) => ({ ...d, overlays: [...d.overlays.filter((o) => o.kind !== "caption"), ...captions] }))) return;
        openPanel("captions"); setSelected(captions[0].id); setTime(captions[0].start);
        setNotice(translate("{0} imported subtitles. You can correct them in the transcript.", captions.length));
      });
    }} />
    <KeyboardHelp open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    <ConfirmDialog open={!!undoAsk} onOpenChange={(open) => { if (!open) setUndoAsk(null); }} title={translate("Undo the agent changes?")}
      description={translate("You have changed the assembly after this response. By undoing it, you also miss those changes of yours.")} confirmLabel="Deshacer"
      onConfirm={() => { const id = undoAsk; setUndoAsk(null); if (id) void undoAssistant(id, true, true); }} />
    <ExportDialog key={exportQuality} defaultQuality={exportQuality} open={exportOpen} onOpenChange={setExportOpen} format={format} duration={total} clipCount={doc.clips.length} overlayCount={doc.overlays.length} disabled={locked || !!running} error={exportError} onExport={launchExport} fileName={`${title.trim() || "VideoGen"}.mp4`} exportFolder={exportFolder} />
    <header className="pro-topbar">
      <Link href="/" className="pro-back" aria-label={translate("Back to projects")}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m15 5-7 7 7 7" /></svg><span>{translate("Projects")}</span></Link>
      <div className="pro-crumbs"><input aria-label={translate("Project name")} value={title} size={Math.max(8, Math.min(46, title.length + 1))} maxLength={MAX_PROJECT_TITLE_CHARS} disabled={locked} onChange={(e) => { setTitle(e.target.value); setSaveError(null); }} onBlur={() => { if (!title.trim()) setTitle(savedDetails.title); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setTitle(savedDetails.title); e.currentTarget.blur(); } }} /></div>
      {!focusMode && <PassChip passes={project.passes} busy={agent.busy} onOpen={openAssistant} />}
      <span className={`pro-save-status ${saveError ? 'has-error' : ''}`} role="status">{saving ? <i className="pro-spinner" aria-hidden /> : <EditorIcon name={dirty || scriptDirty ? 'save' : 'check'} />}<span>{saving ? translate("Saving…") : saveError ? translate("Error when saving") : dirty || scriptDirty ? translate("Unsaved changes") : translate("Saved")}</span></span>
      <div className="pro-topbar-actions">
        <Menu><MenuTrigger asChild><Button className="pro-project-menu" size="icon-sm" aria-label={translate("Project options")}>•••</Button></MenuTrigger><MenuContent><MenuItem onSelect={saveAll} disabled={locked || (!dirty && !scriptDirty) || saving}>{translate("Save now")}</MenuItem><MenuItem onSelect={goToScript}>{translate("Script and generation")}</MenuItem><MenuItem onSelect={openInspector}>{translate("Inspector")}</MenuItem><MenuItem onSelect={() => setShortcutsOpen(true)}>{translate("Keyboard shortcuts")}</MenuItem><MenuItem asChild><Link href="/library">{translate("Global library")}</Link></MenuItem><MenuItem asChild><Link href="/settings">{translate("App settings")}</Link></MenuItem>{renders.length > 0 && <MenuItem onSelect={() => openPanel("exports")}>{translate("Previous exports")}</MenuItem>}<MenuSeparator /><MenuItem asChild><Link href="/">{translate("Back to projects")}</Link></MenuItem></MenuContent></Menu>
        <ToolButton ref={assistantButtonRef} icon="chat" label={translate("Assistant")} aria-pressed={rightOpen && !inspectorOpen} onClick={rightOpen && !inspectorOpen ? closeSide : openAssistant} />
        {latest?.url && <Menu><MenuTrigger asChild><Button variant="outline" size="sm" className="pro-download" aria-label={translate("Share or download the latest export")}><EditorIcon name="export" /><span>{translate("Share")}</span></Button></MenuTrigger><MenuContent>
          <MenuItem icon={<EditorIcon name="export" />} onSelect={() => void shareLatest()}>{translate("Share the last MP4…")}</MenuItem>
          <MenuItem icon={<EditorIcon name="import" />} onSelect={() => { if (latest?.url) void saveVideo(`${latest.url}&download=1`, `${title}.mp4`).catch(() => setError(translate("You couldn't save the video."))); }}>{translate("Download MP4")}</MenuItem>
        </MenuContent></Menu>}
        <Button variant="primary" size="sm" className="pro-export-button" disabled={locked || !!running || (!hasTimeline && !hasScript)} onClick={exportVideo}>
          {running ? translate("Exporting") : !hasTimeline && hasScript ? translate("Generate video") : translate("Export")}
        </Button>
      </div>
    </header>
    {conflict && <div className="pro-conflict" role="alert"><span>{translate("The project changed in another session, your local changes are still here.")}</span><button disabled={locked || saving} onClick={() => { checkpoint(); accept(project.edit); setTitle(projectTitle); setFormat(project.format); setSavedDetails({ title: projectTitle, format: project.format }); setSaveError(null); }}>{translate("Load saved version")}</button></div>}
    <div className="pro-workbench">
      {!focusMode && <nav ref={toolRailRef} className="pro-tool-rail" aria-label={translate("Project tools")}>{LIBRARY_PANELS.filter((item) => item.id !== 'assistant').map((item) => <button key={item.id} type="button" data-tool={item.id} aria-pressed={showLibrary && panel === item.id} onClick={() => choosePanel(item.id)}><span><EditorIcon name={item.icon} /></span><small>{item.label}</small></button>)}<div className="mt-auto" /><button type="button" onClick={() => setShortcutsOpen(true)} aria-label={translate("Keyboard shortcuts")}><span><EditorIcon name="keyboard" /></span><small>{translate("Shortcuts")}</small></button></nav>}
      <aside style={{ display: focusMode || !showLibrary ? "none" : undefined }} className="pro-library" aria-label={activePanel.label}>
        <header>
          <strong>{activePanel.label}</strong>
          <div className="pro-library-actions">
            {(panel === "media" || panel === "audio") && <Button variant="outline" size="sm" className="pro-library-import" disabled={locked} onClick={() => openImport(false, panel === "audio")}><EditorIcon name="plus" />{translate("Import")}</Button>}
            <ToolButton icon="close" label={translate("Close tools panel")} onClick={dismissTools} />
          </div>
        </header>
        <div style={{ display: panel === "script" ? "contents" : "none" }}>
          <ScriptTools project={project} title={title.trim() || savedDetails.title} format={format} onFormatChange={(value) => { setFormat(value); setSaveError(null); }}
            saveRef={saveScript} audio={studioAudio} tab={scriptTab} onTabChange={setScriptTab} onDirtyChange={setScriptDirty}
            disabled={locked || !!running} onLoadVideo={useRenderedVideo} onFocusScene={handleFocusScene} />
        </div>
        {panel === "exports" ? <ExportHistory project={project} disabled={locked || !!running} /> : panel !== "script" && renderLibrary(panel)}
      </aside>
      {rightOpen && <SideResizer />}
      <main className="pro-stage" aria-label={translate("Timeline preview")}>
        <div className="pro-canvas-container">
          {empty && !focusMode && !guides ? (
            <div className="pro-stage-empty">
              <div>
                <span className="pro-stage-empty-icon"><EditorIcon name={agent.busy ? "sparkles" : "film"} /></span>
                <h2>{running ? translate("Your preview will appear here") : agent.busy ? translate("The assistant is working on your video") : hasScript ? translate("Your script is ready to review") : translate("Start building your video")}</h2>
                {!running && (agent.busy ? (
                  rightOpen && !inspectorOpen ? null : <Button variant="outline" onClick={openAssistant}><EditorIcon name="chat" />{translate("Open assistant")}</Button>
                ) : (
                  <>
                    <p>{hasScript ? translate("Review your scenes before generating the video.") : translate("Drop media here to add it to the timeline.")}</p>
                    <div className="pro-stage-empty-actions">
                      {hasScript ? (
                        <Button variant="primary" onClick={goToScript}><EditorIcon name="script" />{translate("Review script")}</Button>
                      ) : (
                        <Button variant="primary" disabled={locked} onClick={() => openImport()}><EditorIcon name="import" />{translate("Import files")}</Button>
                      )}
                      <Button variant="outline" onClick={() => openPanel("media")}><EditorIcon name="media" />{translate("Browse library")}</Button>
                    </div>
                  </>
                ))}
              </div>
            </div>
          ) : viewGenerated && latest?.url ? (
            <video key={latest.id} ref={generatedVideo} src={latest.url} playsInline preload="metadata" className="unified-render-preview" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => { setTime(total); setPlaying(false); }} onClick={togglePlay} />
          ) : (
            <EditCanvas doc={preview ?? doc} format={format} time={time >= total ? Math.max(0, total - 0.001) : time} playing={playing} selected={selected} disabled={locked} guides={guides} zoom={canvasZoom === 'fit' ? null : Number(canvasZoom)} onSelect={(id) => selectElement(id, false)} onChange={patchOverlay} onDragStart={beginInteraction} onDragEnd={endInteraction} onError={reportError} />
          )}
          {!hasTimeline && latest?.url && !running && !focusMode && <div className="pro-floating-tools">
            <Button size="sm" variant="outline" disabled={locked} onClick={useRenderedVideo}>{translate("Take the video to the timeline")}</Button>
          </div>}
          {selected && !empty && <div className="pro-floating-tools"><span>{overlay ? overlay.kind === 'caption' ? translate("Subtitle") : translate("Text") : asset?.kind === 'audio' ? 'Audio' : 'Clip'}</span><span className="editor-divider" />{clip && <ToolButton icon="split" label={translate("Divide in cursor")} shortcut="Ctrl / ⌘ B" disabled={locked || !canSplit} onClick={splitSelected} />}<ToolButton icon="duplicate" label={translate("Double selection")} shortcut="Ctrl / ⌘ D" disabled={locked} onClick={duplicateSelected} /><ToolButton icon="settings" label={translate("Open inspector")} aria-pressed={rightOpen && inspectorOpen} onClick={openInspector} /><ToolButton icon="trash" label={translate("Remove Selection")} shortcut="Supr" disabled={locked} onClick={removeSelected} /><ToolButton icon="close" label={translate("Deselect")} onClick={() => setSelected(null)} /></div>}
          {running && <div className="unified-render-progress">
            <span className="pro-spinner" aria-hidden />
            <strong role="status">{cancellingRun === running.id ? translate("Cancelling export…") : STAGES[running.stage ?? ""] ?? translate("Preparing the video")}</strong>
            <progress aria-label={translate("Export progress")} value={running.progress} max={100} />
            <span>{Math.round(running.progress)}%</span>
            <Button size="sm" variant="outline" disabled={cancellingRun === running.id} onClick={async () => {
              setCancellingRun(running.id);
              try {
                const result = await cancelVideoAction(running.id);
                if (!result.ok) throw new Error(result.error);
              } catch {
                setCancellingRun(null);
                setError(translate("The export could not be cancelled."));
              }
            }}>{translate("Cancel")}</Button>
          </div>}{dragFiles && <div className="pro-drop-overlay"><EditorIcon name="import" /><strong>{translate("Let go to import")}</strong><span>{translate("Your files are added to the project.")}</span></div>}
        </div>
        <div className="pro-transport">
          <div className="pro-transport-clock"><span>{clock(time)}</span><small>/ {clock(total)}</small></div>
          <div className="pro-playback-buttons">
            <ToolButton icon="start" label={translate("Go to the beginning")} className="editor-tool pro-skip" disabled={empty} onClick={() => seek(0)} />
            <ToolButton icon="previous" label={translate("Previous frame")} shortcut="←" disabled={empty} onClick={() => seek(time - 1 / 30)} />
            <ToolButton icon={playing ? "pause" : "play"} label={playing ? translate("Pause preview") : translate("Play preview")} shortcut={translate("Space")} variant="primary" className="editor-tool pro-play" disabled={empty} onClick={togglePlay} />
            <ToolButton icon="next" label={translate("Next frame")} shortcut="→" disabled={empty} onClick={() => seek(time + 1 / 30)} />
            <ToolButton icon="end" label={translate("Go to end")} className="editor-tool pro-skip" disabled={empty} onClick={() => seek(total)} />
          </div>
          <div className="pro-transport-side">
            <Select aria-label={translate("Project format")} value={format} disabled={locked} className="pro-format-select" size="sm" onValueChange={(v) => { setFormat(v as VideoFormat); setSaveError(null); }}>
              <SelectItem value="vertical" hint={translate("Vertical") + " · 1080 × 1920"}>9:16</SelectItem>
              <SelectItem value="horizontal" hint={translate("Horizontal") + " · 1920 × 1080"}>16:9</SelectItem>
            </Select>
            <Select aria-label={translate("Canvas zoom")} value={canvasZoom} className="pro-zoom-select" size="sm" onValueChange={setCanvasZoom}>
              <SelectItem value="fit">{translate("Fit")}</SelectItem>
              <SelectItem value="0.5">50%</SelectItem><SelectItem value="0.75">75%</SelectItem><SelectItem value="1">100%</SelectItem>
            </Select>
            <ToolButton icon="guides" label={translate("Show frame guides")} className="editor-tool pro-guides" aria-pressed={guides} onClick={() => setGuides(!guides)} />
            <ToolButton icon="expand" label={focusMode ? translate("Exit focus mode") : translate("Focus mode")} shortcut="F" aria-pressed={focusMode} onClick={() => setFocusMode(!focusMode)} />
          </div>
        </div>
      </main>
      {rightOpen && <aside className={inspectorOpen ? "pro-context-inspector" : "unified-agent"} aria-label={inspectorOpen ? translate("Properties inspector") : translate("Studio assistant")}>
        <header>
          <ToggleGroup<"assistant" | "inspector"> aria-label={translate("Sidebar")} value={inspectorOpen ? "inspector" : "assistant"} onValueChange={(value) => value === "assistant" ? openAssistant() : openInspector()}>
            <ToggleGroupItem value="assistant">{translate("Assistant")}{agent.busy && <i className="pro-assistant-dot" aria-hidden />}</ToggleGroupItem>
            <ToggleGroupItem value="inspector">{translate("Inspector")}</ToggleGroupItem>
          </ToggleGroup>
          <ToolButton icon="close" label={translate("Close Panel")} onClick={dismissSide} />
        </header>
        {!inspectorOpen ? <>
          <PassesStrip {...passProps} />
          <AgentChat nextStep={nextStep} project={project} agent={agent} disabled={locked} selected={selected} prompt={prompt} onPrompt={setPrompt} onSend={sendMessage} runWithChanges={runWithChanges} onUndo={(id, edited) => void undoAssistant(id, edited)} onOpenScript={(tab) => { setScriptTab(tab); openPanel("script"); }} onImport={() => openImport()} onOpenExports={() => openPanel("exports")} onExport={exportVideo} hasMontage={hasTimeline} />
        </> : <div className="pro-inspector-content" key={selected}>
        {(clip || overlay) && <div className="pro-selection-heading"><span><EditorIcon name={overlay ? overlay.kind === 'caption' ? 'captions' : 'text' : asset?.kind === 'audio' ? 'volume' : 'media'} /></span><div><strong>{overlay ? overlay.text.slice(0, 45) || translate("Text without content") : asset?.name}</strong><small>{(overlay?.duration ?? clip?.duration ?? 0).toFixed(2)}{translate("seconds")}</small></div></div>}
        {overlay ? <>
          <section className="pro-inspector-section"><label className="pro-label">{translate("Content")}<textarea aria-label={translate("Content of text")} value={overlay.text} rows={3} disabled={locked} maxLength={1000} aria-invalid={!overlay.text.trim()} onChange={(e) => patchOverlay(overlay.id, { text: e.target.value })} /></label><div className="grid grid-cols-2 gap-3"><NumberField label={translate("Size (px)")} value={overlay.fontSize} min={12} max={200} disabled={locked} onChange={(fontSize) => patchOverlay(overlay.id, { fontSize })} /><label className="pro-label">{translate("Alignment")}<Select aria-label={translate("Alignment of the text")} value={overlay.align} disabled={locked} onValueChange={(align) => patchOverlay(overlay.id, { align: align as EditOverlay['align'] })}><SelectItem value="left">{translate("Left")}</SelectItem><SelectItem value="center">{translate("Center")}</SelectItem><SelectItem value="right">{translate("Right")}</SelectItem></Select></label></div><ColorField label={translate("Text color")} value={overlay.color} disabled={locked} onChange={(color) => patchOverlay(overlay.id, { color })} /><div className="pro-background-control"><ColorField label={translate("Text background")} value={overlay.background} disabled={locked} onChange={(background) => patchOverlay(overlay.id, { background })} /><button type="button" disabled={locked} onClick={() => patchOverlay(overlay.id, { background: overlay.background === 'transparent' ? '#101018' : 'transparent' })}>{overlay.background === 'transparent' ? translate("Add Background") : 'Quitar fondo'}</button></div></section>
          <details className="pro-inspector-details" open><summary>{translate("Duration")}</summary><div className="grid grid-cols-2 gap-3"><NumberField label={translate("Home (s)")} value={overlay.start} max={7200 - overlay.duration} disabled={locked} onChange={(start) => setItemStart(overlay.id, start)} /><NumberField label={translate("Duration (s)")} value={overlay.duration} min={0.04} max={7200 - overlay.start} disabled={locked} onChange={(duration) => setItemDuration(overlay, duration)} /></div></details>
          <details className="pro-inspector-details"><summary>{translate("Position and size")}</summary><div className="grid grid-cols-2 gap-3"><NumberField label={translate("Position X (%)")} value={overlay.x} max={100 - overlay.width} disabled={locked} onChange={(x) => patchOverlay(overlay.id, { x })} /><NumberField label={translate("Y position (%)")} value={overlay.y} max={95} disabled={locked} onChange={(y) => patchOverlay(overlay.id, { y })} /><NumberField label={translate("Width (%)")} value={overlay.width} min={5} max={100 - overlay.x} disabled={locked} onChange={(width) => patchOverlay(overlay.id, { width })} /></div><p>{translate("Drag the text to put on the canvas.")}</p></details>
          {overlay.kind === 'caption' && <Button variant="outline" size="sm" className="mx-4" disabled={locked} onClick={() => change((d) => ({ ...d, overlays: d.overlays.map((o) => o.kind === 'caption' ? { ...o, x: overlay.x, y: overlay.y, width: overlay.width, fontSize: overlay.fontSize, fontFamily: overlay.fontFamily, fontStyle: overlay.fontStyle, fontWeight: overlay.fontWeight, color: overlay.color, background: overlay.background, align: overlay.align } : o) }))}>{translate("Apply style to all subtitles")}</Button>}
        </> : clip && asset ? <>
          {asset.kind !== 'audio' && <section className="pro-inspector-section"><span className="pro-section-label">{translate("Encounter")}</span><div className="pro-fit-options">{([['contain',translate("Contain")],['cover',translate("Fill")]] as const).map(([fit,label]) => <button type="button" key={fit} aria-pressed={clip.fit === fit} disabled={locked} onClick={() => patchClip({ fit })}><span className={`pro-fit-diagram pro-fit-${fit}`} /><strong>{label}</strong></button>)}</div></section>}
          {asset.kind !== 'audio' && <section className="pro-inspector-section"><span className="pro-section-label">{translate("Entry transition")}</span><div className="pro-chip-options" role="group" aria-label={translate("Entry transition")}>{CLIP_TRANSITIONS.map((value) => <button type="button" key={value} aria-pressed={clip.transition === value} disabled={locked} onClick={() => patchClip({ transition: value })}>{TRANSITION_LABELS[value]}</button>)}</div><span className="pro-section-label">{translate("Camera movement")}</span><div className="pro-chip-options" role="group" aria-label={translate("Camera movement")}>{CLIP_MOTIONS.map((value) => <button type="button" key={value} aria-pressed={clip.motion === value} disabled={locked} onClick={() => patchClip({ motion: value })}>{MOTION_LABELS[value]}</button>)}</div>{asset.kind === 'video' && <><span className="pro-section-label">{translate("Speed")}</span><div className="pro-chip-options" role="group" aria-label={translate("Speed")}>{SPEED_CHOICES.map((value) => <button type="button" key={value} aria-pressed={(clip.speed ?? 1) === value} disabled={locked} onClick={() => applyEffects('selected', { speed: value })}>{speedLabel(value)}</button>)}</div></>}<button type="button" className="pro-smart-action" disabled={locked || doc.clips.length < 2} onClick={() => applyEffects('all', { transition: clip.transition, motion: clip.motion })}><EditorIcon name="sparkles" /><span>{translate("Apply to all clips")}</span></button></section>}
          {isNarration(asset) && <section className="pro-inspector-section"><span className="pro-section-label">{translate("Voice")}</span><VoiceSwitcher current={project.voiceId} disabled={locked} onApply={changeVoice} /></section>}
          {asset.hasAudio && <section className="pro-inspector-section"><VolumeField key={clip.id} value={clip.volume} onChange={(volume) => patchClip({ volume })} disabled={locked} /></section>}
          <details className="pro-inspector-details" open><summary>{translate("Duration and cutting")}</summary><div className="grid grid-cols-2 gap-3"><NumberField label={translate("Track start (s)")} value={clip.start} max={7200 - clip.duration} disabled={locked} onChange={(start) => setItemStart(clip.id, start)} /><NumberField label={translate("Duration (s)")} value={clip.duration} min={0.04} max={Math.min(7200 - clip.start, asset.kind === "image" ? 7200 : (asset.duration - clip.in) / clipSpeed(clip))} disabled={locked} onChange={(duration) => setItemDuration(clip, duration)} />{asset.kind !== 'image' && <NumberField label={translate("File input (s)")} value={clip.in} max={Math.max(0, asset.duration - 0.04 * clipSpeed(clip))} disabled={locked} onChange={setClipIn} />}</div>{magnetic && asset.kind !== "audio" && (clip.track ?? 0) === 0 && <p>{translate("Turn off the magnetic track to leave gaps between clips.")}</p>}</details>
          {asset.hasAudio && <section className="pro-inspector-section"><span className="pro-section-label">{translate("Smart tools")}</span><button type="button" className="pro-smart-action" disabled={locked} onClick={() => void analyze('transcribe', clip.id)}><EditorIcon name="captions" /><span>{translate("Create subtitles")}<small>{translate("From original audio")}</small></span><span>↗</span></button><button type="button" className="pro-smart-action" disabled={locked} onClick={() => void analyze(asset.kind === 'audio' ? 'beats' : 'silences', clip.id)}><EditorIcon name="split" /><span>{asset.kind === 'audio' ? translate("Synchronize to the rhythm") : 'Quitar silencios'}<small>{translate("Keep the tracks synchronized")}</small></span><span>↗</span></button></section>}
        </> : <><div className="pro-no-selection"><span><EditorIcon name="settings" /></span><h3>{translate("Your project")}</h3><p>{translate("Select a clip or text to see your properties.")}</p></div><section className="pro-inspector-section"><ColorField label={translate("Canvas background")} value={doc.background} disabled={locked} onChange={(background) => change((d) => ({ ...d, background }))} /></section><details className="pro-inspector-details"><summary>{translate("Duration adjustments")}</summary><NumberField label={translate("Minimum duration (s)")} value={doc.duration} min={0.1} max={7200} disabled={locked} onChange={(duration) => change((d) => ({ ...d, duration }))} /><p>{translate("The video extends to the end of the last element.")}</p></details></>}
        </div>}
      </aside>}
      {message && <div className={`pro-toast ${error || saveError || failedRun ? 'is-error' : ''}`} role={error || saveError || failedRun ? 'alert' : 'status'}><EditorIcon name={error || saveError ? 'settings' : 'check'} /><span>{message}</span>{saveError && !conflict ? <button type="button" disabled={locked || saving} onClick={() => void save()}>{translate("Retry")}</button> : <button type="button" aria-label={translate("Close notification")} onClick={() => { setError(null); setSaveError(null); setNotice(null); setDismissedRun(renders[0]?.id ?? null); }}><EditorIcon name="close" /></button>}</div>}
      {(working || (agent.busy && (!rightOpen || inspectorOpen) && (!empty || focusMode || guides))) && (
        <div className="pro-operation-status" role="status">
          <span className="pro-spinner" aria-hidden />
          <span>{working || agent.step || translate("Preparing your changes…")}</span>
          {!working && <button type="button" onClick={openAssistant}>{translate("Open assistant")}</button>}
        </div>
      )}
    </div>
    {!focusMode && <StudioTimeline projectId={project.id} doc={doc} time={time} playing={playing} selected={selected} disabled={locked} magnetic={magnetic} onMagnetic={setMagnetic}
      onSelect={(id) => selectElement(id, false)} onSeek={seek} onBegin={() => setPlaying(false)} onPreview={setPreview} onCommit={(next, group) => change(() => next, { group })}
      onAdd={(id, at, lane) => { const target = doc.assets.find((a) => a.id === id); if (target) placeAsset(target, at, lane); }}
      onImport={() => openImport()} onSplit={splitSelected} canSplit={canSplit} onUndo={undo} onRedo={redo} canUndo={!locked && history.length > 0} canRedo={!locked && future.length > 0} />}
    <footer className="pro-statusbar">
      <span>{focusMode ? translate("Focus mode · F to exit") : selected ? overlay ? translate("Double click to edit · Drag to move · Esc to unselect") : translate("Drag the ends of the clip to cut · Alt off the adjustment") : translate("{0} clips · {1} text overlays", doc.clips.length, doc.overlays.length)}</span>
      {!running && renders.length > 0 && <button type="button" onClick={() => openPanel("exports")}>{translate("Export history")} <span aria-hidden>↗</span></button>}
    </footer>
  </div>;
}
