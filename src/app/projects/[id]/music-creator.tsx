"use client";

import { t as translate, localizedLabels } from "@/lib/i18n";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";

/** Starting points: a click writes one, then the user makes it theirs. */
const EXAMPLES = localizedLabels((t) => [
  t("Calm lofi with piano"),
  t("Energetic electronic for a reel"),
  t("Happy acoustic guitar"),
  t("Epic cinematic with strings"),
  t("Modern and optimistic corporate"),
]);

/** Up to this the clip model (cheaper) covers the video. Kept in step with lib/pipeline/audio/lyria.ts. */
const CLIP_SECONDS = 30;

/**
 * «Crear música con IA»: the user says what it should sound like, Lyria makes it, and it goes under the
 * video (or becomes the project's music). One box, examples to start from, and what it costs, said first.
 */
export function MusicCreator({ available, disabled, hasMusic, seconds, onCreate }: {
  /** GEMINI_API_KEY is set. */
  available: boolean;
  disabled: boolean;
  /** There is already music: the button replaces it. */
  hasMusic: boolean;
  /** How long the track has to last. */
  seconds: number;
  /** Makes the track; resolves with an error to show, or null when it worked. */
  onCreate: (description: string) => Promise<string | null>;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!available) {
    return <div className="space-y-1 rounded-md border border-dashed border-border p-3 text-xs text-muted">
      <strong className="block text-sm font-medium text-foreground">{translate("Create music with AI")}</strong>
      <p>{translate("Add your Google Gemini key (GEMINI_API_KEY) in Settings and restart VideoGen to create music by describing it.")}</p>
    </div>;
  }

  const song = seconds > CLIP_SECONDS + 1;
  async function create() {
    setBusy(true);
    setError(null);
    try {
      const problem = await onCreate(text.trim());
      if (problem) setError(problem);
    } finally {
      setBusy(false);
    }
  }

  return <div className="space-y-2 rounded-md border border-border bg-surface p-3">
    <label htmlFor={`${id}-music`} className="block text-sm font-medium">{translate("Create music with AI")}</label>
    <Textarea id={`${id}-music`} rows={2} maxLength={400} value={text} disabled={disabled || busy} onValueChange={setText}
      placeholder={translate("Describe it: style, instruments and mood. For example: calm lofi with piano and soft rain")} />
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={translate("Examples")}>
      {EXAMPLES.map((example) => (
        <button key={example} type="button" disabled={disabled || busy} onClick={() => setText(example)}
          className="rounded-full border border-border px-2.5 py-1 text-xs text-muted hover:bg-fill hover:text-foreground disabled:opacity-50">{example}</button>
      ))}
    </div>
    <Button variant="primary" size="sm" className="w-full justify-center" disabled={disabled || busy || text.trim().length < 3} onClick={() => void create()}>
      {busy ? translate("Creating the music…") : hasMusic ? translate("Change the music") : translate("Create music")}
    </Button>
    {error ? <p role="alert" className="text-xs text-danger">{error}</p> : <p className="text-xs text-muted">
      {busy
        ? song ? translate("A full song can take a couple of minutes.") : translate("It takes less than a minute.")
        : song
          ? translate("A {0}-second song, instrumental, quiet under the voice. It spends credit from your Google account (about $0.08).", Math.round(seconds))
          : translate("A {0}-second track, instrumental, quiet under the voice. It spends credit from your Google account (about $0.04).", Math.round(seconds))}
    </p>}
  </div>;
}
