import React from "react";
import {
  AbsoluteFill,
  Audio,
  Img,
  Sequence,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
  random,
} from "remotion";
import {
  StyleConfig,
  TransitionKind,
  shotTransition,
} from "../lib/styleConfig";

export interface EditProps {
  images: string[];
  audioSrc: string | null;
  beats: number[];
  config: StyleConfig;
  durationInFrames: number;
}

// nearest beat distance -> pulse 1 at beat, decay to 0 over 0.25s
function beatPulse(timeSec: number, beats: number[]): number {
  let nearest = Infinity;
  for (const b of beats) {
    const d = Math.abs(b - timeSec);
    if (d < nearest) nearest = d;
    if (b > timeSec + 1) break;
  }
  return Math.max(0, 1 - nearest / 0.25);
}

// sharper pulse for thunder (faster decay, brighter), only on strong beats
function thunderPulse(timeSec: number, beats: number[]): number {
  let nearest = Infinity;
  let idx = -1;
  for (let i = 0; i < beats.length; i++) {
    const d = Math.abs(beats[i] - timeSec);
    if (d < nearest) {
      nearest = d;
      idx = i;
    }
    if (beats[i] > timeSec + 0.5) break;
  }
  if (idx % 2 !== 0) return 0; // every 2nd beat = strong hit
  return Math.max(0, 1 - nearest / 0.12);
}

interface EntryStyle {
  opacity: number;
  transform: string;
  filter?: string;
}

function entryTransition(
  kind: TransitionKind,
  progress: number,
  jitter: number // -1..1, for glitch
): EntryStyle {
  const p = Math.min(1, Math.max(0, progress));
  switch (kind) {
    case "fade":
      return { opacity: p, transform: "none" };
    case "slide":
      return { opacity: 1, transform: `translateX(${(1 - p) * 100}%)` };
    case "slideleft":
      return { opacity: 1, transform: `translateX(${(1 - p) * -100}%)` };
    case "slideup":
      return { opacity: 1, transform: `translateY(${(1 - p) * 100}%)` };
    case "slidedown":
      return { opacity: 1, transform: `translateY(${(1 - p) * -100}%)` };
    case "zoomblur":
      return {
        opacity: p,
        transform: `scale(${1.4 - 0.4 * p})`,
        filter: `blur(${(1 - p) * 12}px)`,
      };
    case "whip":
      return {
        opacity: p < 0.5 ? p * 2 : 1,
        transform: `translateX(${(1 - p) * 60}%)`,
        filter: `blur(${(1 - p) * 18}px)`,
      };
    case "flip":
      return {
        opacity: p < 0.3 ? p / 0.3 : 1,
        transform: `perspective(1200px) rotateY(${(1 - p) * 90}deg)`,
      };
    case "glitch":
      return {
        opacity: p < 0.5 ? 0.4 + p : 1,
        transform: `translateX(${(1 - p) * jitter * 40}px)`,
        filter:
          p < 1
            ? `hue-rotate(${(1 - p) * jitter * 90}deg) saturate(${1 + (1 - p) * 2})`
            : undefined,
      };
    case "cut":
    default:
      return { opacity: 1, transform: "none" };
  }
}

const Shot: React.FC<{
  src: string;
  index: number;
  startFrame: number;
  config: StyleConfig;
  beats: number[];
}> = ({ src, index, startFrame, config, beats }) => {
  const frame = useCurrentFrame(); // local to sequence (0 at shot start)
  const { fps } = useVideoConfig();
  const globalTime = (startFrame + frame) / fps;
  const pulse = beatPulse(globalTime, beats);

  const transFrames = Math.max(1, Math.round(config.transitionDuration * fps));
  const kind = shotTransition(config.transition, index);
  const jitter = random(`g-${index}-${frame}`) * 2 - 1;
  const entry = entryTransition(kind, frame / transFrames, jitter);

  let scale = 1.04;
  if (config.zoom) scale += config.zoomIntensity * pulse;

  let x = 0;
  let y = 0;
  if (config.shake) {
    const amp = config.shakeIntensity * (0.4 + pulse);
    x = (random(`x-${index}-${frame}`) - 0.5) * 2 * amp;
    y = (random(`y-${index}-${frame}`) - 0.5) * 2 * amp;
  }

  return (
    <AbsoluteFill style={{ opacity: entry.opacity }}>
      <Img
        src={src}
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover",
          transform: `translate(${x}px, ${y}px) scale(${scale}) ${entry.transform}`,
          filter: entry.filter,
        }}
      />
    </AbsoluteFill>
  );
};

export const EditComposition: React.FC<EditProps> = ({
  images,
  audioSrc,
  beats,
  config,
  durationInFrames,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const globalTime = frame / fps;
  const cutFrames = Math.max(1, Math.round(config.cutDuration * fps));
  const pulse = beatPulse(globalTime, beats);
  const thunder = config.thunder ? thunderPulse(globalTime, beats) : 0;

  const shotCount = images.length ? Math.ceil(durationInFrames / cutFrames) : 0;

  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      {Array.from({ length: shotCount }).map((_, i) => (
        <Sequence
          key={i}
          from={i * cutFrames}
          durationInFrames={cutFrames}
          layout="none"
        >
          <Shot
            src={images[i % images.length]}
            index={i}
            startFrame={i * cutFrames}
            config={config}
            beats={beats}
          />
        </Sequence>
      ))}

      {config.vignette && (
        <AbsoluteFill
          style={{
            background:
              "radial-gradient(ellipse at center, rgba(0,0,0,0) 40%, rgba(0,0,0,0.85) 100%)",
            pointerEvents: "none",
          }}
        />
      )}

      {config.flash && (
        <AbsoluteFill
          style={{
            backgroundColor: "#fff",
            opacity: interpolate(pulse, [0, 1], [0, 0.45]),
            pointerEvents: "none",
          }}
        />
      )}

      {/* THUNDER: bluish-white lightning strobe on strong beats */}
      {config.thunder && thunder > 0 && (
        <AbsoluteFill
          style={{
            background:
              "linear-gradient(180deg, rgba(220,235,255,1) 0%, rgba(150,190,255,0.6) 100%)",
            opacity: thunder * 0.9,
            mixBlendMode: "screen",
            pointerEvents: "none",
          }}
        />
      )}

      {config.grain && (
        <AbsoluteFill
          style={{
            opacity: 0.08,
            pointerEvents: "none",
            backgroundImage:
              "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='120'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='4'/%3E%3C/filter%3E%3Crect width='120' height='120' filter='url(%23n)'/%3E%3C/svg%3E\")",
          }}
        />
      )}

      {audioSrc && <Audio src={audioSrc} />}
    </AbsoluteFill>
  );
};
