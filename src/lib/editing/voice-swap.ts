import type { WordTiming } from "@/lib/domain";
import { clipSpeed, MIN_CAPTION, type EditAsset, type EditClip, type EditDocument } from "./schema";

/**
 * Putting a new voice on a montage that already has one, without building it again. Another voice says
 * the same words at its own pace, so each narration clip changes length. Instead of moving it alone (it
 * would talk over the next one, and the subtitles would no longer follow it), the montage is re-timed
 * around it: what happens while it talks follows the new voice word by word (subtitle cues, the cuts
 * between shots), and everything after it moves by the difference. Pictures stretch or shrink to keep
 * covering the same words; sounds keep their length. The user's own edits stay as they were.
 */

export interface VoiceSwap {
  /** File with the old voice: every clip of it on the timeline gets the new one. */
  from: string;
  /** File with the new voice, already in the library or added by the swap. */
  to: EditAsset;
  /** When each word sounds in the old and the new file (seconds from the file's start). The same words: they anchor the re-timing. */
  oldWords: WordTiming[];
  newWords: WordTiming[];
  oldDuration: number;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Old file time → new file time, through the words both takes say. With other words (or none), a
 * straight stretch from start to end.
 */
export function sourceWarp(oldWords: WordTiming[], newWords: WordTiming[], oldDuration: number, newDuration: number): (s: number) => number {
  const anchors: [number, number][] = [[0, 0]];
  if (oldWords.length && oldWords.length === newWords.length) {
    oldWords.forEach((w, i) => {
      anchors.push([w.start, newWords[i].start], [w.end, newWords[i].end]);
    });
  }
  anchors.push([oldDuration, newDuration]);
  // Only points that move forward in both files: a provider's odd timing cannot fold time back.
  const clean: [number, number][] = [];
  for (const [a, b] of anchors.sort((x, y) => x[0] - y[0])) {
    const last = clean.at(-1);
    if (!last || (a > last[0] + 1e-4 && b > last[1] + 1e-4 && a <= oldDuration + 1e-3 && b <= newDuration + 1e-3)) clean.push([a, b]);
  }
  if (clean.at(-1)![0] < oldDuration - 1e-4) clean.push([oldDuration, Math.max(newDuration, clean.at(-1)![1] + 1e-3)]);
  return (s) => {
    if (s <= 0) return s * (newDuration / Math.max(oldDuration, 1e-3));
    for (let i = 1; i < clean.length; i++) {
      const [a0, b0] = clean[i - 1], [a1, b1] = clean[i];
      if (s <= a1) return b0 + ((s - a0) / (a1 - a0)) * (b1 - b0);
    }
    const [a, b] = clean.at(-1)!;
    return b + (s - a);
  };
}

/** Puts every swap on the montage, one after the other (each re-times what comes after it). Pure. */
export function swapVoices(doc: EditDocument, swaps: VoiceSwap[]): { doc: EditDocument; swapped: number } {
  let next = doc;
  let swapped = 0;
  for (const swap of swaps) {
    const pieces = next.clips.filter((c) => c.assetId === swap.from).sort((a, b) => a.start - b.start);
    if (!pieces.length) continue;
    if (!next.assets.some((a) => a.id === swap.to.id)) next = { ...next, assets: [...next.assets, swap.to] };
    const warp = sourceWarp(swap.oldWords, swap.newWords, swap.oldDuration, swap.to.duration);
    // A narration cut in pieces by the user: each piece is re-timed on its own, in timeline order.
    for (const { id } of pieces) {
      const piece = next.clips.find((c) => c.id === id)!;
      next = swapPiece(next, piece, swap.to, warp);
    }
    swapped++;
  }
  // The old voice files stay in the library: undoing the change in the studio puts them back on the timeline.
  return { doc: next, swapped };
}

function swapPiece(doc: EditDocument, piece: EditClip, to: EditAsset, warp: (s: number) => number): EditDocument {
  const speed = clipSpeed(piece);
  const start = piece.start, end = piece.start + piece.duration;
  const newIn = Math.max(0, warp(piece.in));
  const newOut = Math.min(to.duration, warp(piece.in + piece.duration * speed));
  const newDuration = Math.max(0.04, (newOut - newIn) / speed);
  const delta = newDuration - piece.duration;
  // Montage time → montage time: before the piece nothing moves, inside it follows the words, after it everything moves by the difference.
  const at = (t: number) => {
    if (t <= start + 1e-4) return t;
    if (t >= end - 1e-4) return t + delta;
    return start + (warp(piece.in + (t - start) * speed) - newIn) / speed;
  };
  const assetOf = (c: EditClip) => doc.assets.find((a) => a.id === c.assetId);
  const clips = doc.clips.map((c): EditClip => {
    if (c.id === piece.id) return { ...c, assetId: to.id, in: round(newIn), duration: round(newDuration) };
    const asset = assetOf(c);
    const s = at(c.start), e = at(c.start + c.duration);
    if (!asset || asset.kind === "audio") {
      // A sound keeps its length (a music bed that runs past the piece can grow, as far as its file goes).
      const grows = c.start < start && c.start + c.duration > end;
      const room = asset ? (asset.duration - c.in) / clipSpeed(c) : c.duration;
      return { ...c, start: round(s), duration: round(grows ? Math.max(0.04, Math.min(e - s, room)) : c.duration) };
    }
    const duration = Math.max(0.04, e - s);
    if (asset.kind === "image") return { ...c, start: round(s), duration: round(duration) };
    // A video that has to cover more than its file has plays slower, rather than leaving the screen black.
    const available = asset.duration - c.in;
    const fits = duration * clipSpeed(c) <= available + 1e-3;
    return { ...c, start: round(s), duration: round(duration), ...(fits ? {} : { speed: Math.max(0.25, Math.floor((available / duration) * 1000) / 1000) }) };
  });
  const overlays = doc.overlays.map((o) => {
    const s = at(o.start), e = at(o.start + o.duration);
    return { ...o, start: round(s), duration: round(Math.max(o.kind === "caption" ? MIN_CAPTION : 0.04, e - s)) };
  });
  return { ...doc, duration: round(doc.duration >= end - 1e-4 ? doc.duration + delta : doc.duration), clips, overlays };
}
