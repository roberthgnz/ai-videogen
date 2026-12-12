"use client";

import { t as translate } from "@/lib/i18n";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { VoicePicker } from "./voice-picker";

/**
 * Changing who narrates a video that already has a voice, in one step: listen, pick, «Usar esta voz».
 * Every scene and every narration on the timeline is said again by the new voice, in place: cuts,
 * subtitles and the user's own edits follow it. Nothing to save first, nothing to rebuild after.
 */
export function VoiceSwitcher({ current, disabled, onApply }: {
  current: string | null;
  disabled: boolean;
  /** Changes the voice; resolves with an error to show, or null when it worked. */
  onApply: (voiceId: string) => Promise<string | null>;
}) {
  const [choice, setChoice] = useState<string | null>(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The project's voice changed elsewhere (or this change worked): the list follows it.
  const [seen, setSeen] = useState(current);
  if (seen !== current) { setSeen(current); setChoice(current); }
  const changed = !!choice && choice !== current;

  async function apply() {
    if (!choice) return;
    setBusy(true);
    setError(null);
    try {
      setError(await onApply(choice));
    } finally {
      setBusy(false);
    }
  }

  return <div className="space-y-2">
    <VoicePicker value={choice} allowNone={false} disabled={disabled || busy} onChange={(voiceId) => { setChoice(voiceId); setError(null); }} />
    <Button variant={changed ? "primary" : "outline"} size="sm" className="w-full justify-center" disabled={disabled || busy || !changed} onClick={() => void apply()}>
      {busy ? translate("Changing the voice…") : changed ? translate("Use this voice") : translate("This is the current voice")}
    </Button>
    {error ? <p role="alert" className="text-xs text-danger">{error}</p> : <p className="text-xs text-muted">
      {busy
        ? translate("Recording the whole narration again with the new voice. It takes a moment per scene.")
        : translate("Press ▶ to listen to each voice. The whole video is narrated again with the one you choose, and the cuts and subtitles follow it. It spends voice credit.")}
    </p>}
  </div>;
}
