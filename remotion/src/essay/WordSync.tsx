import React from "react";
import { interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { FONT } from "../fonts";
import type { Block, EssayPalette, Word } from "./types";

const WordSpan: React.FC<{ w: Word; t: number; p: EssayPalette; big: boolean }> = ({ w, t, p, big }) => {
  // reveal 0.16 s before the word starts (ref: words appear with slight anticipation), blur-in
  const t0 = w.s - 0.12;
  const k = interpolate(t, [t0, t0 + 0.22], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const ease = 1 - Math.pow(1 - k, 3);
  const color = w.accent ? p.accent : big ? p.ink : p.sub ?? p.ink;
  return (
    <span
      style={{
        display: "inline-block",
        marginRight: big ? "0.26em" : "0.28em",
        color,
        opacity: ease,
        filter: `blur(${(1 - ease) * 10}px)`,
        transform: `translateY(${(1 - ease) * 10}px) scale(${0.96 + ease * 0.04})`,
        transformOrigin: "left center",
        whiteSpace: "pre",
      }}
    >
      {w.w}
    </span>
  );
};

export const WordSync: React.FC<{ b: Block; p: EssayPalette; align: "left" | "center"; hasVisual?: boolean }> = ({ b, p, align, hasVisual }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = b.start + frame / fps; // absolute time
  const top = b.words.filter((w) => w.line === "top");
  const big = b.words.filter((w) => w.line === "big");
  // block fade out at end
  const out = interpolate(t, [b.end - 0.18, b.end - 0.02], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });

  // Der Block weiss selbst, ob unter ihm eine Karte steht. Das aus dem Block
  // zu lesen statt es durchreichen zu lassen heisst: ein Aufrufer kann es
  // nicht vergessen und die Ueberlappung zurueckholen.
  const karte = hasVisual ?? (!!b.visual && b.visual !== "none");

  const bigLen = (b.big ?? "").length;
  // Mit Karte etwas kleiner, aber nur etwas. Der Versuch vom 4.12., hier auf
  // 88 und einen 360-Pixel-Streifen zu gehen, hat die Haltezeit von elf auf
  // fuenf Sekunden halbiert: das Bild war zu zwei Dritteln leer.
  const bigSize = karte
    ? (bigLen > 90 ? 68 : bigLen > 70 ? 78 : bigLen > 44 ? 92 : 104)
    : (bigLen > 90 ? 76 : bigLen > 70 ? 86 : bigLen > 44 ? 100 : 116);
  const topLen = (b.top ?? "").length;
  const topSize = karte ? (topLen > 64 ? 44 : 50) : (topLen > 64 ? 46 : 54);
  // Das Karten-Band geht von 700 bis 1700 und die Karte steht darin mittig,
  // belegt also rund 1010 bis 1390. Der Text darf deshalb bis 920 reichen -
  // nicht nur bis 660, wie ich zuerst angenommen hatte.
  const rahmen: React.CSSProperties = karte
    ? { top: 300, height: 620, justifyContent: "flex-end" }
    : { top: 340, bottom: 300, justifyContent: "center" };
  return (
    <div
      style={{
        position: "absolute",
        left: 76,
        right: 76,
        ...rahmen,
        fontFamily: FONT,
        textAlign: align,
        opacity: out,
        display: "flex",
        flexDirection: "column",
        alignItems: align === "center" ? "center" : "flex-start",
      }}
    >
      {top.length ? (
        <div style={{ fontSize: topSize, fontWeight: 600, lineHeight: 1.28, letterSpacing: "-0.005em", marginBottom: karte ? 16 : 18, display: "flex", flexWrap: "wrap", justifyContent: align === "center" ? "center" : "flex-start" }}>
          {top.map((w, i) => <WordSpan key={i} w={w} t={t} p={p} big={false} />)}
        </div>
      ) : null}
      {big.length ? (
        <div style={{ fontSize: bigSize, fontWeight: 800, lineHeight: 1.06, letterSpacing: "-0.022em", display: "flex", flexWrap: "wrap", justifyContent: align === "center" ? "center" : "flex-start" }}>
          {big.map((w, i) => <WordSpan key={i} w={w} t={t} p={p} big />)}
        </div>
      ) : null}
    </div>
  );
};
