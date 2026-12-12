"use client";

import { t as translate, localizedLabels } from "@/lib/i18n";
import { useActionState, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/field";
import { Select, SelectItem } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { VideoFormat } from "@/lib/domain";
import { AUDIO_FILE, MAX_IMPORT_FILES, planImport, VISUAL_FILE } from "@/lib/editing/import-plan";
import { MAX_UPLOAD_BYTES } from "@/lib/editing/upload";
import { PRESET_IDS, STYLE_PRESETS, type PresetId } from "@/presets";
import { attachReferencesAction, createProjectAction, createVideoProjectAction, importLibraryAssetAction, startHomeAgentAction, type CreateProjectState, type LibraryItem } from "./actions";
import { AgentModelPicker } from "./agent-model-picker";
import { REFERENCE_ACCEPT, ReferenceChip, ReferenceLibraryDialog, ReferenceMenu, WriteReferenceDialog, attachItem, fileDraft, type DraftReference } from "./home-references";
import { LibraryIcon, LibraryPickerDialog, libraryKey } from "./home-library";
import "./new-project-form.css";

const initialState: CreateProjectState = { error: null, topic: "" };

const EXAMPLES = localizedLabels((translate) => ([translate("Why the sky is blue"), translate("3 habits for better sleep"), translate("The history of coffee in 45 seconds")]));
const EDIT_EXAMPLES = localizedLabels((translate) => ([translate("Make a 30-second reel with the best moments"), translate("Cut the silences and add music")]));
type StartMode = "create" | "edit" | "blank";
const START_MODES = localizedLabels((translate) => ([
  { id: "create", label: translate("From an idea"), description: translate("Generate a video with AI"), Icon: SparklesIcon },
  { id: "edit", label: translate("With my files"), description: translate("Import footage to edit"), Icon: UploadIcon },
  { id: "blank", label: translate("Blank canvas"), description: translate("Build it in the editor"), Icon: CanvasIcon },
] as const));

const ACCEPT = ".mp4,.mov,.m4v,.webm,.mkv,.png,.jpg,.jpeg,.webp,.mp3,.wav,.m4a,.ogg,.flac,.aac";

/**
 * A file waiting in the composer: one picked from this computer (with a local preview while it is there)
 * or one already in the library (with its cover), which goes into the project without uploading again.
 */
type Attachment = { key: string; name: string; kind: "video" | "image" | "audio"; url: string | null } & (
  | { source: "file"; file: File }
  | { source: "library"; assetId: string }
);

function kindOf(name: string): Attachment["kind"] | null {
  if (AUDIO_FILE.test(name)) return "audio";
  if (!VISUAL_FILE.test(name)) return null;
  return /\.(png|jpe?g|webp)$/i.test(name) ? "image" : "video";
}

async function uploadFile(url: string, file: File) {
  if (!file.size || file.size > MAX_UPLOAD_BYTES) throw new Error(translate("The file must be between 1 byte and 256 MB."));
  const body = new FormData();
  body.set("file", file);
  const response = await fetch(url, { method: "POST", body });
  const data = await response.json().catch(() => null) as { id?: string; edit?: { assets: { id: string }[] }; error?: string } | null;
  if (!response.ok || !data) throw new Error(data?.error || translate("You couldn't import the file."));
  return data;
}

export function NewProjectForm({ defaultPreset, defaultFormat }: { defaultPreset: PresetId; defaultFormat: VideoFormat }) {
  const router = useRouter();
  const [state, formAction, pending] = useActionState(createProjectAction, initialState);
  const [mode, setMode] = useState<StartMode>("create");
  const [topics, setTopics] = useState({ create: "", edit: "" });
  const [chosenPreset, setPreset] = useState<PresetId | null>(null);
  const [createFormat, setCreateFormat] = useState<VideoFormat | null>(null);
  const [blankFormat, setBlankFormat] = useState<VideoFormat | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<{ label: string; done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Some files made it in and some did not: the project exists, so the user decides whether to open it. */
  const [partial, setPartial] = useState<{ id: string; notes: string[]; mode: "create" | "edit"; skipAssistant?: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [referencesByMode, setReferencesByMode] = useState<{ create: DraftReference[]; edit: DraftReference[] }>({ create: [], edit: [] });
  const [writingReference, setWritingReference] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [mediaLibraryOpen, setMediaLibraryOpen] = useState(false);
  const referenceFileRef = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const urlsRef = useRef(new Set<string>());
  const [creating, setCreating] = useState(false);
  const busy = pending || uploading || creating;
  const editing = mode === "edit";
  const blank = mode === "blank";
  const preset = chosenPreset ?? defaultPreset;
  const format = (blank ? blankFormat : createFormat) ?? defaultFormat;
  const draftMode = editing ? "edit" : "create";
  const topic = topics[draftMode];
  const references = referencesByMode[draftMode];
  const hasVisual = attachments.some((a) => a.kind !== "audio");
  const partialRef = useRef<HTMLDivElement>(null);

  function setTopic(value: string) {
    setTopics((drafts) => ({ ...drafts, [draftMode]: value }));
  }

  function setReferences(value: DraftReference[]) {
    setReferencesByMode((drafts) => ({ ...drafts, [draftMode]: value }));
  }

  function switchMode(next: StartMode) {
    setMode(next);
    setError(null);
  }

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [topic, blank]);

  useEffect(() => {
    if (partial) partialRef.current?.focus();
  }, [partial]);

  /** Set once a launch hands off to the editor: the next time the page hides, the composer starts over. */
  const launched = useRef(false);

  // With Cache Components the home page is hidden (not unmounted) while the editor is open, so on "back"
  // its state would return: the old files, references and prompt, and a spinner stuck on the last step.
  // Once a launch has gone through, empty the composer as the page hides. A draft left without launching
  // stays as it was, previews included (so they are not freed on hide).
  useLayoutEffect(() => () => {
    if (!launched.current) return;
    launched.current = false;
    urlsRef.current.forEach((u) => URL.revokeObjectURL(u));
    urlsRef.current.clear();
    setAttachments([]); setReferencesByMode({ create: [], edit: [] }); setTopics({ create: "", edit: "" }); setMode("create");
    setProgress(null); setError(null); setPartial(null);
    setUploading(false); setCreating(false);
  }, []);

  // The plain-topic and blank-canvas launches go through the form action: if it answers with an error
  // instead of redirecting, nothing was launched.
  useEffect(() => { if (state.error) launched.current = false; }, [state]);

  function attach(picked: File[]) {
    if (busy || partial) return;
    switchMode("edit");
    const supported = picked.filter((f) => kindOf(f.name));
    if (supported.length === 0) { setError(translate("Admitted formats: video (MP4, MOV, M4V, WebM, MKV), image (PNG, JPG, WebP) and audio (MP3, WAV, M4 A, OGG, FLAC, AAC).")); return; }
    const skipped = picked.length - supported.length;
    const known = new Set(attachments.map((a) => a.key));
    const fresh = supported.filter((file) => {
      const key = `${file.name}:${file.size}:${file.lastModified}`;
      if (known.has(key)) return false;
      known.add(key);
      return true;
    });
    const room = MAX_IMPORT_FILES - attachments.length;
    if (fresh.length > room) setError(translate("You can import up to {0} files at once.", MAX_IMPORT_FILES));
    else if (skipped) setError(translate("{0} file {1} with unadmitted format was omitted {2}.", skipped, skipped === 1 ? "" : "s", skipped === 1 ? "" : "ieron"));
    const added: Attachment[] = fresh.slice(0, Math.max(0, room)).map((file) => {
      const kind = kindOf(file.name)!;
      const url = kind === "audio" ? null : URL.createObjectURL(file);
      if (url) urlsRef.current.add(url);
      return { key: `${file.name}:${file.size}:${file.lastModified}`, source: "file", file, name: file.name, kind, url };
    });
    if (added.length) setAttachments([...attachments, ...added]);
  }

  /** Files picked from the library join the attachments as they are: nothing to upload, just their place in the order. */
  function attachFromLibrary(picked: LibraryItem[]) {
    if (busy || partial) return;
    switchMode("edit");
    const known = new Set(attachments.map((a) => a.key));
    const fresh = picked.filter((item) => !known.has(libraryKey(item.id)));
    const room = MAX_IMPORT_FILES - attachments.length;
    if (fresh.length > room) setError(translate("You can import up to {0} files at once.", MAX_IMPORT_FILES));
    const added: Attachment[] = fresh.slice(0, Math.max(0, room)).map((item) => ({ key: libraryKey(item.id), source: "library", assetId: item.id, name: item.name, kind: item.kind, url: item.thumbnail }));
    if (added.length) setAttachments([...attachments, ...added]);
  }

  function detach(key: string) {
    const gone = attachments.find((a) => a.key === key);
    if (gone?.source === "file" && gone.url) { URL.revokeObjectURL(gone.url); urlsRef.current.delete(gone.url); }
    setAttachments(attachments.filter((a) => a.key !== key));
    setError(null);
  }

  function addReferences(drafts: DraftReference[]) {
    setError(null);
    const known = new Set(references.map((r) => r.key));
    const fresh = drafts.filter((draft) => {
      if (known.has(draft.key)) {
        if (draft.source === "file" && draft.preview) URL.revokeObjectURL(draft.preview);
        return false;
      }
      known.add(draft.key);
      return true;
    });
    const room = Math.max(0, 40 - references.length);
    if (fresh.length > room) setError(translate("You can add up to 40 references."));
    for (const d of fresh.slice(room)) if (d.source === "file" && d.preview) URL.revokeObjectURL(d.preview);
    const added = fresh.slice(0, room);
    for (const d of added) if (d.source === "file" && d.preview) urlsRef.current.add(d.preview);
    if (added.length) setReferences([...references, ...added]);
  }

  function removeReference(key: string) {
    const gone = references.find((r) => r.key === key);
    if (gone?.source === "file" && gone.preview) { URL.revokeObjectURL(gone.preview); urlsRef.current.delete(gone.preview); }
    setReferences(references.filter((r) => r.key !== key));
  }

  /**
   * Puts the composer's references into the new project: uploads reference files (as files of the
   * project, not on the timeline) and then attaches all of them. Returns what could not be added.
   */
  async function attachDraftReferences(id: string, mode: "create" | "edit"): Promise<string[]> {
    if (!references.length) return [];
    const notes: string[] = [];
    const items: NonNullable<ReturnType<typeof attachItem>>[] = [];
    for (const [i, draft] of references.entries()) {
      let assetId: string | undefined;
      if (draft.source === "file") {
        setProgress({ label: translate("By raising {0} reference to {1} · {2}", i + 1, references.length, draft.file.name), done: i, total: references.length });
        try {
          const data = await uploadFile(`/api/projects/${id}/media`, draft.file);
          assetId = data.edit?.assets.at(-1)?.id;
          if (!assetId) throw new Error(translate("You couldn't import the file."));
        } catch (e) {
          notes.push(`${draft.file.name}: ${e instanceof Error ? e.message : translate("He couldn't get on.")}`);
          continue;
        }
      }
      const item = attachItem(draft, assetId);
      if (item) items.push(item);
    }
    setProgress({ label: translate("By keeping references…"), done: references.length, total: references.length });
    const result = await attachReferencesAction(id, items, mode).catch(() => ({ error: translate("The references could not be added."), skipped: [] as string[] }));
    if (result.error) notes.push(result.error);
    for (const skipped of result.skipped) notes.push(translate("It could not be copied {0}.", skipped));
    return notes;
  }

  /** Opens the new project, handing the typed instruction (if any) to the agent first. */
  async function openProject(id: string, mode: "create" | "edit" = "edit", sendInstruction = true) {
    const instruction = topic.trim();
    if (sendInstruction && instruction) {
      setProgress({ label: translate("Starting the assistant…"), done: 1, total: 1 });
      const result = await startHomeAgentAction(id, instruction, mode).catch(() => ({ error: translate("The connection to the editor was lost.") }));
      if (result.error) {
        const detail = translate("The assistant could not start. {0}", result.error);
        setPartial((previous) => ({ id, mode, notes: [...(previous?.notes ?? []), detail], skipAssistant: true }));
        setProgress(null); setCreating(false); setUploading(false);
        return;
      }
    }
    launched.current = true;
    router.push(`/projects/${id}`);
  }

  /** A video written by the agent, with references: the project first, then its references, then the agent. */
  async function submitCreateWithReferences() {
    setError(null); setPartial(null); setCreating(true);
    setProgress({ label: translate("Creating the project…"), done: 0, total: 1 });
    const created = await createVideoProjectAction({ topic, preset, format }).catch(() => ({ ok: false as const, error: translate("The project could not be created.") }));
    if (!created.ok) { setProgress(null); setError(created.error); setCreating(false); return; }
    const notes = await attachDraftReferences(created.id, "create");
    if (notes.length) { setProgress(null); setPartial({ id: created.id, notes, mode: "create" }); setCreating(false); return; }
    await openProject(created.id, "create");
  }

  /**
   * Imports the attached files into a new project. Each goes up in its own request (so each has its own
   * 256 MB limit and a progress line): the first creates the project, the rest are added to it and placed
   * on the timeline. Videos and images follow in the order chosen; audio goes last, as music under them.
   * Files from the library are not uploaded: the project uses the library's copy.
   */
  async function submitImport() {
    if (busy) return;
    setError(null); setPartial(null);
    const plan = planImport(attachments);
    if (!plan.ok) { setError(plan.error); return; }
    const { ordered } = plan;
    setUploading(true);
    let id: string | null = null;
    const notes: string[] = [];
    for (const [i, item] of ordered.entries()) {
      setProgress({ label: translate("Importing {0} of {1} · {2}", i + 1, ordered.length, item.name), done: i, total: ordered.length });
      try {
        if (item.source === "library") {
          const result = await importLibraryAssetAction(id, item.assetId);
          if (!result.ok) throw new Error(result.error);
          id ??= result.id;
          continue;
        }
        const data = await uploadFile(id ? `/api/projects/${id}/media?place=1` : "/api/projects/import", item.file);
        if (!id && !data.id) throw new Error(translate("The project could not be created."));
        id ??= data.id ?? null;
      } catch (e) {
        notes.push(`${item.name}: ${e instanceof Error ? e.message : translate("It couldn't be imported.")}`);
      }
    }
    if (!id) {
      setProgress(null);
      setError([translate("No files were imported."), ...notes].join("\n"));
      setUploading(false);
      return;
    }
    notes.push(...(await attachDraftReferences(id, "edit")));
    if (notes.length) { setProgress(null); setPartial({ id, notes, mode: "edit" }); setUploading(false); return; }
    setProgress({ label: translate("Opening the editor…"), done: ordered.length, total: ordered.length });
    await openProject(id);
  }

  const shownError = error || (!editing && !blank && state.topic === topic.trim() ? state.error : null);
  const canSend = !busy && !partial && (blank || (editing ? hasVisual : topic.trim().length > 0));

  return (
    <div className="home-create">
      <ToggleGroup<StartMode>
        variant="cards"
        aria-label={translate("How to start")}
        value={mode}
        onValueChange={switchMode}
        disabled={busy || !!partial}
        className="composer-modes"
      >
        {START_MODES.map(({ id, label, description, Icon }) => (
          <ToggleGroupItem key={id} value={id} variant="cards" aria-label={label} className="composer-mode-option">
            <span className="composer-mode-icon"><Icon /></span>
            <span><strong>{label}</strong><small>{description}</small></span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <form
        ref={formRef}
        action={formAction}
        onSubmit={(e) => {
          if (!canSend) { e.preventDefault(); return; }
          if (!blank && (editing || references.length)) {
            e.preventDefault();
            if (editing) void submitImport();
            else void submitCreateWithReferences();
            return;
          }
          launched.current = true;
        }}
        className="composer"
        data-dragging={dragging || undefined}
        data-mode={mode}
        onDragEnter={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          if (!busy && !partial) { dragDepth.current++; setDragging(true); }
        }}
        onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
        onDragLeave={(e) => {
          if (e.dataTransfer.types.includes("Files") && --dragDepth.current <= 0) {
            dragDepth.current = 0;
            setDragging(false);
          }
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault(); dragDepth.current = 0; setDragging(false);
          const files = Array.from(e.dataTransfer.files);
          if (files.length) attach(files);
        }}
      >
        {blank ? (
          <div className="composer-field">
            <p className="composer-field-label">{translate("Choose a canvas format")}</p>
            <ToggleGroup<VideoFormat> variant="cards" aria-label={translate("Format")} value={format} onValueChange={setBlankFormat} disabled={busy} className="composer-formats">
              <ToggleGroupItem value="vertical" variant="cards" className="composer-format-option">
                <span className="composer-format-icon is-vertical" aria-hidden />
                <span><strong>{translate("Vertical")} · 9:16</strong><small>1080 × 1920</small></span>
              </ToggleGroupItem>
              <ToggleGroupItem value="horizontal" variant="cards" className="composer-format-option">
                <span className="composer-format-icon" aria-hidden />
                <span><strong>{translate("Horizontal")} · 16:9</strong><small>1920 × 1080</small></span>
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
        ) : (
          <>
            {editing && (
              <div className="composer-import">
                <div className="composer-import-head">
                  <div>
                    <p className="composer-field-label">{translate("Files for this video")}</p>
                    <p>{attachments.length > 0 && !hasVisual
                      ? translate("Add at least one video or image: audio is only used as music.")
                      : translate("Drop videos or images here. Add audio for the soundtrack.")}</p>
                  </div>
                  <div className="composer-import-actions">
                    <Button variant="outline" size="sm" disabled={busy || !!partial || attachments.length >= MAX_IMPORT_FILES} onClick={() => fileRef.current?.click()}>
                      <UploadIcon />{translate("Add files")}
                    </Button>
                    <Button variant="glass" size="sm" disabled={busy || !!partial || attachments.length >= MAX_IMPORT_FILES} onClick={() => setMediaLibraryOpen(true)}>
                      <LibraryIcon />{translate("From library")}
                    </Button>
                  </div>
                </div>
                {attachments.length > 0 && (
                  <ul className="composer-files" aria-label={translate("Attachments")}>
                    {attachments.map((a) => (
                      <li key={a.key} className="composer-file" title={a.source === "library" ? translate("{0} · from your library", a.name) : a.name}>
                        <span className="composer-thumb" aria-hidden>
                          {a.url && (a.kind === "image" || a.source === "library") ? (
                            // eslint-disable-next-line @next/next/no-img-element -- local blob preview or library cover
                            <img src={a.url} alt="" />
                          ) : a.kind === "video" && a.url ? (
                            <video src={`${a.url}#t=0.1`} muted playsInline preload="metadata" />
                          ) : (
                            <AudioIcon />
                          )}
                          {a.kind === "video" && <span className="composer-thumb-badge"><PlayIcon /></span>}
                        </span>
                        <span className="composer-file-name">{a.name}</span>
                        {!busy && !partial && (
                          <button type="button" className="composer-file-remove" aria-label={translate("Remove {0}", a.name)} onClick={() => detach(a.key)}>
                            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg>
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {references.length > 0 && (
              <div className="home-ref-tray" role="list" aria-label={translate("References")}>
                {references.map((r) => (
                  <div role="listitem" key={r.key}>
                    <ReferenceChip draft={r} disabled={busy || !!partial} onRoles={(roles) => setReferences(references.map((x) => x.key === r.key ? { ...x, roles } : x))} onRemove={() => removeReference(r.key)} />
                  </div>
                ))}
              </div>
            )}
            <div className="composer-field">
              <Label htmlFor="new-topic" className="composer-field-label">
                {editing ? translate("Editing instructions (optional)") : translate("Video idea")}
              </Label>
              <textarea
                id="new-topic"
                ref={inputRef}
                name="topic"
                rows={2}
                maxLength={2000}
                value={topic}
                readOnly={busy || !!partial}
                onChange={(e) => { setTopic(e.target.value); setError(null); }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing && canSend) {
                    e.preventDefault();
                    formRef.current?.requestSubmit();
                  }
                }}
                onPaste={(e) => {
                  const files = Array.from(e.clipboardData.files);
                  if (files.length) { e.preventDefault(); attach(files); }
                }}
                placeholder={editing ? translate("Tell the assistant what to change, or open the editor to work manually.") : translate("Describe the topic, audience, and style you have in mind…")}
                aria-describedby={shownError ? "new-topic-error" : undefined}
                aria-keyshortcuts="Control+Enter Meta+Enter"
              />
              {!topic && (!editing || hasVisual) && (
                <ul className="composer-examples" aria-label={translate("Examples")}>
                  {(editing ? EDIT_EXAMPLES : EXAMPLES).map((example) => (
                    <li key={example}>
                      <Button variant="chip" size="none" disabled={busy || !!partial} onClick={() => {
                        setTopic(example);
                        inputRef.current?.focus();
                      }}>{example}</Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
        {blank && <input type="hidden" name="workspace" value="blank" />}
        <input type="hidden" name="preset" value={preset} />
        <input type="hidden" name="format" value={format} />
        <input hidden multiple type="file" ref={referenceFileRef} accept={REFERENCE_ACCEPT} onChange={(e) => {
          const files = Array.from(e.target.files ?? []); e.target.value = "";
          const drafts = files.map(fileDraft).filter((d): d is DraftReference => d !== null);
          addReferences(drafts);
          if (drafts.length < files.length) setError(translate("Some files do not have an admitted format and have been omitted."));
        }} />
        <input hidden multiple type="file" ref={fileRef} accept={ACCEPT} onChange={(e) => { const files = Array.from(e.target.files ?? []); e.target.value = ""; if (files.length) attach(files); }} />

        {progress && (
          <div className="composer-progress" role="status" aria-live="polite">
            <span className="truncate">{progress.label}</span>
            <span className="composer-progress-track" aria-hidden>
              <span style={{ transform: `scaleX(${Math.max(0.06, progress.done / progress.total)})` }} />
            </span>
          </div>
        )}

        {shownError && <p id="new-topic-error" role="alert" className="composer-error">{shownError}</p>}
        <div className="composer-toolbar">
          {!blank && <div className="composer-options">
            {!editing && <>
              <Select
                size="sm"
                aria-label={translate("Style")}
                value={preset}
                disabled={busy || !!partial}
                onValueChange={(v) => setPreset(v as PresetId)}
                className="!w-auto !border-transparent !bg-foreground/[0.05] !shadow-none hover:!bg-foreground/[0.09]"
                leading={<span aria-hidden className="h-2.5 w-2.5 flex-none rounded-full" style={{ background: STYLE_PRESETS[preset].accent }} />}
              >
                {PRESET_IDS.map((id) => (
                  <SelectItem key={id} value={id} hint={STYLE_PRESETS[id].hint}>
                    {STYLE_PRESETS[id].label}
                  </SelectItem>
                ))}
              </Select>
              <ToggleGroup<VideoFormat> aria-label={translate("Format")} value={format} onValueChange={setCreateFormat} disabled={busy || !!partial}>
                <ToggleGroupItem value="vertical" aria-label={translate("Vertical 9:16")}>9:16</ToggleGroupItem>
                <ToggleGroupItem value="horizontal" aria-label={translate("Horizontal 16:9")}>16:9</ToggleGroupItem>
              </ToggleGroup>
            </>}
            <ReferenceMenu count={references.length} disabled={busy || !!partial} onUpload={() => referenceFileRef.current?.click()} onWrite={() => setWritingReference(true)} onLibrary={() => setLibraryOpen(true)} />
            {(!editing || topic.trim()) && <AgentModelPicker side="bottom" disabled={busy || !!partial} />}
          </div>}
          <Button type="submit" variant="primary" disabled={!canSend} className="composer-submit">
            {busy ? translate("Opening project…") : editing ? translate("Import and open editor") : blank ? translate("Open editor") : translate("Create with AI")}
            {busy ? <span className="typing-dot" aria-hidden /> : <ArrowIcon />}
          </Button>
        </div>

        {dragging && (
          <div className="composer-drop" aria-hidden>
            <UploadIcon />
            <strong>{translate("Release to attach your files")}</strong>
            <small>{translate("Video, image and audio · up to {0} files", MAX_IMPORT_FILES)}</small>
          </div>
        )}
      </form>

      <WriteReferenceDialog open={writingReference} onOpenChange={setWritingReference} onAdd={(d) => addReferences([d])} />
      <ReferenceLibraryDialog open={libraryOpen} onOpenChange={setLibraryOpen} taken={new Set(references.map((r) => r.key))} onAdd={addReferences} />
      <LibraryPickerDialog open={mediaLibraryOpen} onOpenChange={setMediaLibraryOpen} taken={new Set(attachments.map((a) => a.key))} room={MAX_IMPORT_FILES - attachments.length} onAdd={attachFromLibrary} />

      {partial && (
        <div ref={partialRef} tabIndex={-1} role="group" aria-labelledby="partial-title" className="composer-partial">
          <p id="partial-title">{partial.skipAssistant ? translate("Project created. You can open the editor now.") : translate("Project created with some missing files or references.")}</p>
          <ul className="list-disc pl-5 text-danger">{Array.from(new Set(partial.notes)).map((note) => <li key={note}>{note}</li>)}</ul>
          <Button variant="primary" disabled={busy} onClick={() => {
            setCreating(true);
            void openProject(partial.id, partial.mode, !partial.skipAssistant);
          }}>{busy ? translate("Opening project…") : translate("Open editor anyway")}</Button>
        </div>
      )}
    </div>
  );
}

function SparklesIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M11 3l2.4 6.6L20 12l-6.6 2.4L11 21l-2.4-6.6L2 12l6.6-2.4L11 3ZM20 3v6m-3-3h6" /></svg>;
}

function ArrowIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M4 12h15m-6-6 6 6-6 6" /></svg>;
}

function UploadIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 15V4M7 9l5-5 5 5M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3" />
    </svg>
  );
}

function CanvasIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M3.5 15.5l4.5-4 4 3.5 3-2.5 5 4" />
    </svg>
  );
}

function AudioIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 18V5l11-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="17" cy="16" r="3" />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg width="8" height="8" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M7 4.5v15l13-7.5z" />
    </svg>
  );
}
