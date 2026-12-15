import type { EditOverlay } from "./schema";

/**
 * Inline CSS of an overlay, camelCase like a React `style` prop. A plain type keeps the engine free of React;
 * the literal values still fit React's CSSProperties.
 */
export type OverlayStyle = {
  position: "absolute"; left: string; top: string; width: string; fontSize: string;
  color: string; background: string; textAlign: EditOverlay["align"]; whiteSpace: "pre-wrap"; overflowWrap: "anywhere";
  fontFamily: string; fontStyle: NonNullable<EditOverlay["fontStyle"]>; fontWeight: number;
  lineHeight: number; padding: string; boxSizing: "border-box"; margin: number;
};

/** Canvas uses output coordinates and scales as a whole, including text and padding. */
export function overlayStyle(o: EditOverlay): OverlayStyle {
  return { position: "absolute", left: `${o.x}%`, top: `${o.y}%`, width: `${o.width}%`, fontSize: `${o.fontSize}px`,
    color: o.color, background: o.background, textAlign: o.align, whiteSpace: "pre-wrap", overflowWrap: "anywhere",
    fontFamily: o.fontFamily === "serif" ? "Georgia, 'Times New Roman', serif"
      : o.fontFamily === "mono" ? "'Courier New', monospace"
      : o.fontWeight && o.fontWeight !== 700 ? "Arial, sans-serif" : "VideoGenCanvas, sans-serif",
    fontStyle: o.fontStyle ?? "normal", fontWeight: o.fontWeight ?? 700,
    lineHeight: 1.18, padding: "0.3em", boxSizing: "border-box", margin: 0 };
}
