"use client";

import { t as translate } from "@/lib/i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { cn } from "@/components/ui/cn";

interface VoiceOption {
  id: string;
  name: string;
  category?: string;
  labels?: Record<string, string>;
  previewUrl?: string | null;
}

/** From this many voices on, a search box filters the list. */
const SEARCH_FROM = 8;

/**
 * Voice selector backed by /api/voices (the TTS provider's list). Every voice has its own ▶ to hear it
 * before choosing, and a click on the row chooses it: no dropdown to open and close between samples.
 */
export function VoicePicker({ id, value, onChange, allowNone = true, disabled = false }: {
  id?: string;
  value: string | null;
  onChange: (id: string | null) => void;
  /** Offer «No voiceover» (not when the point is to change one voice for another). */
  allowNone?: boolean;
  disabled?: boolean;
}) {
  const [voices, setVoices] = useState<VoiceOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [playing, setPlaying] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const load = useCallback(async (refresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/voices${refresh ? "?refresh=1" : ""}`);
      const json = (await res.json()) as { voices?: VoiceOption[]; error?: string };
      if (!res.ok || !json.voices) throw new Error(json.error ?? `HTTP ${res.status}`);
      setVoices(json.voices);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Fetch-on-mount: setState happens after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  // A sample never keeps sounding after the picker is gone.
  useEffect(() => () => audioRef.current?.pause(), []);

  function toggle(voice: VoiceOption) {
    audioRef.current?.pause();
    if (playing === voice.id || !voice.previewUrl) { setPlaying(null); return; }
    const audio = new Audio(voice.previewUrl);
    audio.onended = () => setPlaying((current) => (current === voice.id ? null : current));
    audio.onerror = () => setPlaying(null);
    audioRef.current = audio;
    setPlaying(voice.id);
    void audio.play().catch(() => setPlaying(null));
  }

  const shown = useMemo(() => {
    const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const list = voices ?? [];
    if (!words.length) return list;
    return list.filter((v) => {
      const haystack = [v.name, v.category, ...Object.values(v.labels ?? {})].join(" ").toLocaleLowerCase();
      return words.every((w) => haystack.includes(w));
    });
  }, [voices, query]);
  const selected = voices?.find((v) => v.id === value);

  if (error) {
    return (
      <div className="space-y-2">
        <p className="text-sm text-danger">{translate("The voices could not be loaded:")} {error}</p>
        <div className="flex gap-2">
          <Input id={id} value={value ?? ""} disabled={disabled} onValueChange={(next) => onChange(next.trim() || null)} placeholder={translate("or paste a voice ID")} className="font-mono" />
          <Button variant="outline" size="sm" className="h-9" onClick={() => load(true)}>{translate("Retry")}</Button>
        </div>
      </div>
    );
  }

  if (loading && !voices) return <p className="rounded-md border border-border px-3 py-2.5 text-sm text-muted" role="status">{translate("Loading voices…")}</p>;

  return (
    <div className="space-y-2">
      {(voices?.length ?? 0) >= SEARCH_FROM && (
        <Input value={query} onValueChange={setQuery} placeholder={translate("Search: name, language, «female»…")} aria-label={translate("Search voices")} />
      )}
      <div id={id} role="radiogroup" aria-label={translate("Voices")} aria-disabled={disabled || undefined} className="max-h-64 overflow-y-auto rounded-md border border-border bg-surface p-1">
        {allowNone && !query && <Row label={translate("No voiceover")} hint={translate("The video goes without narration")} checked={!value} disabled={disabled} onSelect={() => onChange(null)} />}
        {value && voices && !selected && !query && <Row label={value} hint={translate("(not on the list)")} checked disabled={disabled} onSelect={() => onChange(value)} />}
        {groupByCategory(shown).map(([category, group]) => (
          <div key={category} role="group" aria-label={category}>
            <p className="sticky top-0 z-[1] bg-surface px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-muted">{category}</p>
            {group.map((v) => (
              <Row key={v.id} label={v.name} hint={describe(v)} checked={v.id === value} disabled={disabled} onSelect={() => onChange(v.id)}
                play={v.previewUrl ? { playing: playing === v.id, onToggle: () => toggle(v) } : undefined} />
            ))}
          </div>
        ))}
        {!shown.length && <p className="px-2 py-3 text-sm text-muted">{translate("No voice matches «{0}».", query.trim())}</p>}
      </div>
    </div>
  );
}

function Row({ label, hint, checked, disabled, onSelect, play }: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled: boolean;
  onSelect: () => void;
  play?: { playing: boolean; onToggle: () => void };
}) {
  return (
    <div className={cn("flex items-center gap-1 rounded-md", checked ? "bg-tint" : "hover:bg-fill")}>
      {play ? (
        <button type="button" className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-muted hover:bg-fill-strong hover:text-foreground"
          aria-label={play.playing ? translate("Stop the sample of {0}", label) : translate("Listen to {0}", label)} onClick={play.onToggle}>
          {play.playing ? (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden><rect x="6" y="6" width="12" height="12" rx="1.5" /></svg>
          ) : (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M8 5.5v13a1 1 0 001.5.86l10.5-6.5a1 1 0 000-1.72L9.5 4.64A1 1 0 008 5.5z" /></svg>
          )}
        </button>
      ) : <span className="w-8 shrink-0" aria-hidden />}
      <button type="button" role="radio" aria-checked={checked} disabled={disabled} onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-2 text-left disabled:opacity-60">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm">{label}</span>
          {hint && <span className="block truncate text-xs text-muted">{hint}</span>}
        </span>
        {checked && (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-accent" aria-hidden><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
        )}
      </button>
    </div>
  );
}

function describe(v: VoiceOption): string | undefined {
  const bits = [v.labels?.gender, v.labels?.accent, v.labels?.age, v.labels?.languages].filter(Boolean);
  return bits.length ? bits.join(", ") : undefined;
}

function groupByCategory(voices: VoiceOption[]): [string, VoiceOption[]][] {
  const groups = new Map<string, VoiceOption[]>();
  for (const v of voices) {
    const key = v.category ?? translate("Voices");
    groups.set(key, [...(groups.get(key) ?? []), v]);
  }
  return [...groups.entries()];
}
