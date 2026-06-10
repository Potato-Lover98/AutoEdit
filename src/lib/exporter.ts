// Canvas-based exporter. Mirrors EditComposition draw logic on a real
// <canvas> so canvas.captureStream() + MediaRecorder can produce a downloadable
// file (Remotion <Player> is DOM-based and cannot be captured directly).
// Shares StyleConfig + beat + transition logic with the preview for parity.

import { StyleConfig, TransitionKind, shotTransition } from "./styleConfig";

export interface ExportInput {
  imageEls: HTMLImageElement[];
  audioBuffer: AudioBuffer | null;
  beats: number[];
  config: StyleConfig;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  onProgress?: (pct: number) => void;
}

function rand(seed: number): number {
  const x = Math.sin(seed * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

function beatPulse(timeSec: number, beats: number[]): number {
  let nearest = Infinity;
  for (const b of beats) {
    const d = Math.abs(b - timeSec);
    if (d < nearest) nearest = d;
    if (b > timeSec + 1) break;
  }
  return Math.max(0, 1 - nearest / 0.25);
}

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
  if (idx % 2 !== 0) return 0;
  return Math.max(0, 1 - nearest / 0.12);
}

interface Entry {
  alpha: number;
  scaleMul: number;
  scaleX: number; // horizontal squeeze (flip)
  offsetXFrac: number; // fraction of width to slide
  offsetYFrac: number; // fraction of height to slide
  blur: number;
  hue: number; // deg, glitch
}

function entryTransition(
  kind: TransitionKind,
  progress: number,
  jitter: number
): Entry {
  const p = Math.min(1, Math.max(0, progress));
  const base = {
    scaleMul: 1,
    scaleX: 1,
    offsetXFrac: 0,
    offsetYFrac: 0,
    blur: 0,
    hue: 0,
  };
  switch (kind) {
    case "fade":
      return { ...base, alpha: p };
    case "slide":
      return { ...base, alpha: 1, offsetXFrac: 1 - p };
    case "slideleft":
      return { ...base, alpha: 1, offsetXFrac: -(1 - p) };
    case "slideup":
      return { ...base, alpha: 1, offsetYFrac: 1 - p };
    case "slidedown":
      return { ...base, alpha: 1, offsetYFrac: -(1 - p) };
    case "zoomblur":
      return { ...base, alpha: p, scaleMul: 1.4 - 0.4 * p, blur: (1 - p) * 12 };
    case "whip":
      return {
        ...base,
        alpha: p < 0.5 ? p * 2 : 1,
        offsetXFrac: (1 - p) * 0.6,
        blur: (1 - p) * 18,
      };
    case "flip":
      return {
        ...base,
        alpha: p < 0.3 ? p / 0.3 : 1,
        scaleX: Math.max(0.02, Math.abs(Math.cos((1 - p) * (Math.PI / 2)))),
      };
    case "glitch":
      return {
        ...base,
        alpha: p < 0.5 ? 0.4 + p : 1,
        offsetXFrac: (1 - p) * jitter * 0.06,
        hue: (1 - p) * jitter * 90,
      };
    case "cut":
    default:
      return { ...base, alpha: 1 };
  }
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  w: number,
  h: number,
  scale: number,
  dx: number,
  dy: number
) {
  const ir = img.width / img.height;
  const cr = w / h;
  let dw: number, dh: number;
  if (ir > cr) {
    dh = h * scale;
    dw = dh * ir;
  } else {
    dw = w * scale;
    dh = dw / ir;
  }
  ctx.drawImage(img, (w - dw) / 2 + dx, (h - dh) / 2 + dy, dw, dh);
}

function pickRecorderMime(): string {
  const types = [
    "video/mp4;codecs=h264,aac",
    "video/mp4",
    "video/webm;codecs=vp9,opus",
    "video/webm",
  ];
  for (const t of types) if (MediaRecorder.isTypeSupported(t)) return t;
  return "video/webm";
}

export interface ExportResult {
  blob: Blob;
  mimeType: string;
  ext: string;
}

export async function exportVideo(input: ExportInput): Promise<ExportResult> {
  const {
    imageEls,
    audioBuffer,
    beats,
    config,
    width,
    height,
    fps,
    durationSec,
    onProgress,
  } = input;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;

  const videoStream = canvas.captureStream(0);
  const track = videoStream.getVideoTracks()[0] as any;

  let audioCtx: AudioContext | null = null;
  let dest: MediaStreamAudioDestinationNode | null = null;
  if (audioBuffer) {
    audioCtx = new AudioContext();
    dest = audioCtx.createMediaStreamDestination();
  }

  const combined = new MediaStream();
  videoStream.getVideoTracks().forEach((t) => combined.addTrack(t));
  if (dest) dest.stream.getAudioTracks().forEach((t) => combined.addTrack(t));

  const mimeType = pickRecorderMime();
  const recorder = new MediaRecorder(combined, {
    mimeType,
    videoBitsPerSecond: 8_000_000,
  });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  const cutFrames = Math.max(1, Math.round(config.cutDuration * fps));
  const transFrames = Math.max(1, Math.round(config.transitionDuration * fps));
  const totalFrames = Math.ceil(durationSec * fps);

  const done = new Promise<ExportResult>((resolve) => {
    recorder.onstop = () => {
      const blob = new Blob(chunks, { type: mimeType });
      const ext = mimeType.startsWith("video/mp4") ? "mp4" : "webm";
      resolve({ blob, mimeType, ext });
    };
  });

  recorder.start();

  if (audioCtx && dest && audioBuffer) {
    const src = audioCtx.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(dest);
    src.start();
  }

  const frameMs = 1000 / fps;
  let frame = 0;

  await new Promise<void>((resolve) => {
    const renderFrame = () => {
      if (frame >= totalFrames) {
        resolve();
        return;
      }
      const t = frame / fps;
      const pulse = beatPulse(t, beats);
      const thunder = config.thunder ? thunderPulse(t, beats) : 0;

      const shotIndex = Math.floor(frame / cutFrames);
      const localFrame = frame - shotIndex * cutFrames;
      const img = imageEls[shotIndex % imageEls.length];
      const kind = shotTransition(config.transition, shotIndex);
      const jitter = rand(shotIndex * 97 + frame * 3) * 2 - 1;
      const entry = entryTransition(kind, localFrame / transFrames, jitter);

      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, width, height);

      let scale = 1.04 * entry.scaleMul;
      if (config.zoom) scale += config.zoomIntensity * pulse;
      let dx = entry.offsetXFrac * width;
      let dy = entry.offsetYFrac * height;
      if (config.shake) {
        const amp = config.shakeIntensity * (0.4 + pulse);
        dx += (rand(shotIndex * 1000 + frame) - 0.5) * 2 * amp;
        dy += (rand(shotIndex * 2000 + frame * 3) - 0.5) * 2 * amp;
      }

      ctx.save();
      ctx.globalAlpha = entry.alpha;
      const filters: string[] = [];
      if (entry.blur > 0) filters.push(`blur(${entry.blur}px)`);
      if (entry.hue !== 0) filters.push(`hue-rotate(${entry.hue}deg) saturate(2)`);
      if (filters.length) ctx.filter = filters.join(" ");
      if (entry.scaleX !== 1) {
        // horizontal squeeze around center (flip)
        ctx.translate(width / 2, 0);
        ctx.scale(entry.scaleX, 1);
        ctx.translate(-width / 2, 0);
      }
      if (img && img.complete) drawCover(ctx, img, width, height, scale, dx, dy);
      ctx.restore();

      if (config.vignette) {
        const g = ctx.createRadialGradient(
          width / 2,
          height / 2,
          Math.min(width, height) * 0.35,
          width / 2,
          height / 2,
          Math.max(width, height) * 0.7
        );
        g.addColorStop(0, "rgba(0,0,0,0)");
        g.addColorStop(1, "rgba(0,0,0,0.85)");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, width, height);
      }
      if (config.flash && pulse > 0) {
        ctx.fillStyle = `rgba(255,255,255,${0.45 * pulse})`;
        ctx.fillRect(0, 0, width, height);
      }
      if (config.thunder && thunder > 0) {
        const g = ctx.createLinearGradient(0, 0, 0, height);
        g.addColorStop(0, `rgba(220,235,255,${thunder * 0.9})`);
        g.addColorStop(1, `rgba(150,190,255,${thunder * 0.55})`);
        ctx.save();
        ctx.globalCompositeOperation = "screen";
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, width, height);
        ctx.restore();
      }
      if (config.grain) {
        ctx.save();
        ctx.globalAlpha = 0.06;
        for (let i = 0; i < 1500; i++) {
          const gx = rand(frame * 7 + i) * width;
          const gy = rand(frame * 13 + i * 3) * height;
          const v = Math.floor(rand(i + frame) * 255);
          ctx.fillStyle = `rgb(${v},${v},${v})`;
          ctx.fillRect(gx, gy, 1.5, 1.5);
        }
        ctx.restore();
      }

      track.requestFrame?.();
      onProgress?.(Math.round((frame / totalFrames) * 100));
      frame++;
      setTimeout(renderFrame, frameMs);
    };
    renderFrame();
  });

  recorder.stop();
  onProgress?.(100);
  const result = await done;
  audioCtx?.close();
  return result;
}
