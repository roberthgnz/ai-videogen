import { t as translate } from "@/lib/i18n";
import { requireSecret } from "@/lib/env";
import { PipelineError } from "../errors";

/**
 * Background music from Google Lyria through the Gemini API (generateContent, GEMINI_API_KEY).
 * The clip model always makes 30 s (cheaper, faster); the song model makes a couple of minutes and
 * takes its length from the prompt. Every track carries Google's inaudible SynthID watermark.
 */

const API = "https://generativelanguage.googleapis.com/v1beta/models";
export const LYRIA_CLIP = "lyria-3-clip-preview";
export const LYRIA_SONG = "lyria-3.5";
/** What the clip model always makes. Longer videos ask the song model. */
export const LYRIA_CLIP_SECONDS = 30;
/** A song can take minutes to come back. */
const TIMEOUT_MS = 6 * 60 * 1000;

type Fetch = typeof fetch;

interface Part {
  text?: string;
  inlineData?: { mimeType?: string; data?: string };
  inline_data?: { mime_type?: string; data?: string };
}

interface GenerateJson {
  candidates?: { content?: { parts?: Part[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
}

export interface LyriaTrack {
  audio: Buffer;
  extension: "mp3" | "wav";
  model: string;
  /** What the model said about the track (its structure or lyrics), if anything. */
  notes: string;
}

/** The prompt Lyria gets: the user's description, always instrumental (it goes under a voice), and the length for a song. */
export function lyriaPrompt(description: string, seconds: number | null): string {
  const lines = [description.trim().replace(/\s+/g, " ")];
  lines.push("Instrumental only, no vocals, no lyrics. Background music for a video, with a clean ending.");
  if (seconds) lines.push(`About ${Math.round(seconds)} seconds long.`);
  return lines.join("\n");
}

/** Which model fits a video of this length: the 30 s clip when it covers it, the song otherwise. */
export const lyriaModelFor = (seconds: number) => (seconds <= LYRIA_CLIP_SECONDS + 1 ? LYRIA_CLIP : LYRIA_SONG);

export async function generateLyriaMusic(
  description: string,
  options: { seconds: number; signal?: AbortSignal; fetch?: Fetch; apiKey?: () => string },
): Promise<LyriaTrack> {
  const apiKey = (options.apiKey ?? (() => requireSecret("GEMINI_API_KEY")))();
  const model = lyriaModelFor(options.seconds);
  const text = lyriaPrompt(description, model === LYRIA_SONG ? options.seconds : null);
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS);

  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(`${API}/${model}:generateContent`, {
      method: "POST",
      signal,
      headers: { "x-goog-api-key": apiKey, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ text }] }] }),
    });
  } catch (error) {
    const reason = error instanceof Error ? (error.name === "TimeoutError" ? translate("it took too long") : error.message) : String(error);
    throw new PipelineError("composition", translate("Could not connect to Lyria: {0}", reason), { retryable: true, cause: error });
  }
  if (!response.ok) throw lyriaError(response.status, await response.text().catch(() => ""));

  const json = (await response.json()) as GenerateJson;
  const parts = json.candidates?.[0]?.content?.parts ?? [];
  const audioPart = parts.find((p) => p.inlineData?.data || p.inline_data?.data);
  const data = audioPart?.inlineData?.data ?? audioPart?.inline_data?.data;
  if (!data) {
    const reason = json.promptFeedback?.blockReason ?? json.candidates?.[0]?.finishReason;
    throw new PipelineError("composition", reason && reason !== "STOP"
      ? translate("Lyria did not make this music ({0}). Describe it without names of artists or songs, only the style, the instruments and the mood.", reason)
      : translate("Lyria answered without music. Try again or describe it in another way."), { retryable: !reason });
  }
  const mime = audioPart?.inlineData?.mimeType ?? audioPart?.inline_data?.mime_type ?? "";
  return {
    audio: Buffer.from(data, "base64"),
    extension: /wav/i.test(mime) ? "wav" : "mp3",
    model,
    notes: parts.map((p) => p.text?.trim()).filter(Boolean).join("\n").slice(0, 2000),
  };
}

/** A readable error from a Gemini API error body ({ error: { code, message, status } }). */
export function lyriaError(status: number, body: string): PipelineError {
  let detail = body.slice(0, 400);
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string; status?: string } };
    detail = [parsed.error?.status, parsed.error?.message].filter(Boolean).join(": ") || detail;
  } catch {
    // not JSON: keep the raw text
  }
  const hint = status === 400 && /api key/i.test(detail)
    ? translate(" (check GEMINI_API_KEY)")
    : status === 401 || status === 403
      ? translate(" (check GEMINI_API_KEY and that your Google account has Lyria and billing enabled)")
      : status === 404
        ? translate(" (this model is not available for your key)")
        : status === 429
          ? translate(" (limit of requests or quota; retry in a moment)")
          : "";
  return new PipelineError("composition", `Lyria ${status}: ${detail}${hint}`, { retryable: status === 429 || status >= 500 });
}
