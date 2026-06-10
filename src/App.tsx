import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Player, PlayerRef } from "@remotion/player";
import { EditComposition } from "./remotion/EditComposition";
import {
  StyleConfig,
  TransitionSetting,
} from "./lib/styleConfig";
import { decodeAudio, detectBeats } from "./lib/beatDetection";
import { exportVideo } from "./lib/exporter";
import { directEdit, groqAvailable } from "./lib/groq";

const FPS = 30;
const WIDTH = 1080;
const HEIGHT = 1920;
const MIN_IMAGES = 5;
const IMG_RE = /\.(jpe?g|png|webp)$/i;
const MP3_RE = /\.mp3$/i;

type LogLine = { role: "ai" | "sys" | "you"; text: string };

export default function App() {
  const [step, setStep] = useState(1); // 1 images, 2 audio, 3 prompt, 4 run

  const [imageUrls, setImageUrls] = useState<string[]>([]);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);
  const [beats, setBeats] = useState<number[]>([]);
  const [audioDuration, setAudioDuration] = useState(0);

  const [prompt, setPrompt] = useState(
    "Thunder edit: fast cuts, zoom on beat, shake, dark vignette, whip transitions"
  );
  const [config, setConfig] = useState<StyleConfig | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const [log, setLog] = useState<LogLine[]>([]);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [etaTotal, setEtaTotal] = useState(0); // seconds estimate
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [downloadExt, setDownloadExt] = useState("webm");

  const playerRef = useRef<PlayerRef>(null);
  const ranStep4 = useRef(false);

  const pushLog = useCallback(
    (role: LogLine["role"], text: string) =>
      setLog((l) => [...l, { role, text }]),
    []
  );

  // ---------- file ingestion ----------
  const collectFiles = useCallback(
    async (e: React.DragEvent): Promise<File[]> => {
      const files: File[] = [];
      const items = e.dataTransfer.items;
      if (items && items.length && "webkitGetAsEntry" in items[0]) {
        const entries = Array.from(items)
          .map((i) => i.webkitGetAsEntry())
          .filter(Boolean) as any[];
        await Promise.all(entries.map((en) => walkEntry(en, files)));
      } else {
        files.push(...Array.from(e.dataTransfer.files));
      }
      return files;
    },
    []
  );

  const addImages = useCallback((files: File[]) => {
    const imgs = files.filter((f) => IMG_RE.test(f.name));
    if (!imgs.length) return;
    imgs.sort((a, b) => a.name.localeCompare(b.name));
    setImageUrls((prev) => [...prev, ...imgs.map((f) => URL.createObjectURL(f))]);
  }, []);

  const addAudio = useCallback(async (files: File[]) => {
    const audio = files.find((f) => MP3_RE.test(f.name));
    if (!audio) return;
    const url = URL.createObjectURL(audio);
    const buf = await decodeAudio(audio);
    const analysis = detectBeats(buf);
    setAudioUrl(url);
    setAudioBuffer(buf);
    setBeats(analysis.beats);
    setAudioDuration(analysis.duration);
  }, []);

  const onDropImages = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      addImages(await collectFiles(e));
    },
    [collectFiles, addImages]
  );

  const onDropAudio = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      await addAudio(await collectFiles(e));
    },
    [collectFiles, addAudio]
  );

  // ---------- derived ----------
  // cap by maxDuration if set, but never exceed the audio
  const effectiveDuration = useCallback(
    (cfg: StyleConfig) => {
      const base =
        audioDuration > 0
          ? audioDuration
          : Math.max(1, imageUrls.length * cfg.cutDuration);
      return cfg.maxDuration > 0 ? Math.min(base, cfg.maxDuration) : base;
    },
    [audioDuration, imageUrls.length]
  );

  const durationInFrames = useMemo(() => {
    if (config) return Math.max(FPS, Math.ceil(effectiveDuration(config) * FPS));
    return FPS;
  }, [config, effectiveDuration]);

  const inputProps = useMemo(
    () => ({
      images: imageUrls,
      audioSrc: audioUrl,
      beats,
      config: config!,
      durationInFrames,
    }),
    [imageUrls, audioUrl, beats, config, durationInFrames]
  );

  // ---------- render to file with a given config ----------
  const doExport = useCallback(
    async (cfg: StyleConfig) => {
      const durSec = effectiveDuration(cfg);
      setEtaTotal(Math.ceil(durSec));
      setDownloadUrl(null);
      setExporting(true);
      setProgress(0);
      setTimeout(() => playerRef.current?.play(), 300);
      try {
        const imageEls = await Promise.all(
          imageUrls.map(
            (url) =>
              new Promise<HTMLImageElement>((resolve, reject) => {
                const img = new Image();
                img.onload = () => resolve(img);
                img.onerror = reject;
                img.src = url;
              })
          )
        );
        const result = await exportVideo({
          imageEls,
          audioBuffer,
          beats,
          config: cfg,
          width: WIDTH,
          height: HEIGHT,
          fps: FPS,
          durationSec: durSec,
          onProgress: setProgress,
        });
        const url = URL.createObjectURL(result.blob);
        setDownloadUrl(url);
        setDownloadExt(result.ext);
        pushLog("ai", `Done 🔥 your .${result.ext} is ready. Download below.`);
      } catch (e: any) {
        pushLog("sys", "Export failed: " + e.message);
      } finally {
        setExporting(false);
      }
    },
    [effectiveDuration, imageUrls, audioBuffer, beats, pushLog]
  );

  // ---------- step 4: AI direct + auto render ----------
  const runEdit = useCallback(async () => {
    setBusy(true);
    setDownloadUrl(null);
    pushLog("you", prompt);
    pushLog("sys", groqAvailable() ? "AI reviewing your media…" : "Local parse…");

    let cfg: StyleConfig;
    try {
      const r = await directEdit(prompt);
      cfg = r.config;
      pushLog("ai", r.commentary);
    } catch (e: any) {
      const r = await directEdit(prompt);
      cfg = r.config;
      pushLog("sys", "AI error (" + e.message + ") — local fallback.");
      pushLog("ai", r.commentary);
    }
    setConfig(cfg);

    const durSec = effectiveDuration(cfg);
    pushLog("sys", `Rendering ${durSec.toFixed(1)}s — ETA ~${Math.ceil(durSec)}s ▶`);
    setBusy(false);
    await doExport(cfg);
  }, [prompt, effectiveDuration, pushLog, doExport]);

  useEffect(() => {
    if (step === 4 && !ranStep4.current) {
      ranStep4.current = true;
      runEdit();
    }
  }, [step, runEdit]);

  const etaLeft =
    exporting && etaTotal
      ? Math.max(0, Math.ceil(etaTotal * (1 - progress / 100)))
      : 0;

  const reset = () => {
    setStep(1);
    setImageUrls([]);
    setAudioUrl(null);
    setAudioBuffer(null);
    setBeats([]);
    setAudioDuration(0);
    setConfig(null);
    setLog([]);
    setDownloadUrl(null);
    setProgress(0);
    ranStep4.current = false;
  };

  // ---------- UI ----------
  return (
    <div className="min-h-screen text-zinc-100 p-6 max-w-3xl mx-auto">
      <header className="flex items-center justify-between mb-5">
        <h1 className="text-2xl font-black">
          🎬 AutoEdit
          <span className="text-zinc-500 text-sm font-normal ml-2">
            AI viral edit maker
          </span>
        </h1>
        <span
          className={`text-xs ${groqAvailable() ? "text-green-400" : "text-yellow-500"}`}
        >
          {groqAvailable() ? "● Groq AI" : "● local mode"}
        </span>
      </header>

      <Stepper step={step} />

      <div className="mt-5">
        {/* STEP 1 — images */}
        {step === 1 && (
          <div className="space-y-4">
            <DropZone
              dragOver={dragOver}
              setDragOver={setDragOver}
              onDrop={onDropImages}
              title="Drop a folder of images"
              sub=".jpg · .png · .webp — at least 5"
              accept=".jpg,.jpeg,.png,.webp"
              multiple
              onPick={(f) => addImages(f)}
            />
            {imageUrls.length > 0 && (
              <>
                <p className="text-sm text-zinc-400">
                  Loaded {imageUrls.length} image(s)
                  {imageUrls.length < MIN_IMAGES &&
                    ` — need ${MIN_IMAGES - imageUrls.length} more`}
                </p>
                <div className="grid grid-cols-6 gap-2">
                  {imageUrls.map((u, i) => (
                    <img
                      key={i}
                      src={u}
                      className="aspect-square w-full object-cover rounded"
                    />
                  ))}
                </div>
              </>
            )}
            <ProceedBar
              disabled={imageUrls.length < MIN_IMAGES}
              onProceed={() => setStep(2)}
              hint={
                imageUrls.length < MIN_IMAGES
                  ? `Add ${MIN_IMAGES - imageUrls.length} more image(s)`
                  : "Images ready"
              }
            />
          </div>
        )}

        {/* STEP 2 — audio */}
        {step === 2 && (
          <div className="space-y-4">
            <DropZone
              dragOver={dragOver}
              setDragOver={setDragOver}
              onDrop={onDropAudio}
              title="Drop your .mp3"
              sub="at least 1 audio track (drives beat sync)"
              accept=".mp3"
              multiple={false}
              onPick={(f) => addAudio(f)}
            />
            {audioUrl && (
              <div className="rounded-lg bg-zinc-900 border border-green-700 p-3 text-sm">
                ✅ Audio loaded · {audioDuration.toFixed(1)}s · {beats.length} beats
                <audio src={audioUrl} controls className="w-full mt-2" />
              </div>
            )}
            <div className="flex gap-3">
              <BackBtn onClick={() => setStep(1)} />
              <ProceedBar
                disabled={!audioUrl}
                onProceed={() => setStep(3)}
                hint={audioUrl ? "Audio ready" : "Drop an .mp3"}
              />
            </div>
          </div>
        )}

        {/* STEP 3 — prompt */}
        {step === 3 && (
          <div className="space-y-4">
            <label className="block text-sm text-zinc-400">
              Describe the edit — the AI directs it
            </label>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={4}
              className="w-full rounded-lg bg-zinc-900 border border-zinc-700 p-3 text-sm focus:outline-none focus:border-orange-500"
              placeholder="Thunder edit, fast cuts, zoom on beat, whip transitions, grain…"
            />
            <p className="text-xs text-zinc-600">
              Built-ins: ⚡thunder · transitions (fade/slide left·right·up·down/zoomblur/whip
              /chaos) · zoom · shake · vignette · flash · grain · "max 20 seconds"
            </p>
            <div className="flex gap-3">
              <BackBtn onClick={() => setStep(2)} />
              <ProceedBar
                disabled={!prompt.trim()}
                onProceed={() => setStep(4)}
                label="Generate 🔥"
                hint="AI will take it from here"
              />
            </div>
          </div>
        )}

        {/* STEP 4 — AI run */}
        {step === 4 && (
          <div className="space-y-5">
          <div className="grid md:grid-cols-2 gap-5">
            <div className="space-y-3">
              <AiConsole log={log} busy={busy} />

              {exporting && (
                <div>
                  <div className="flex justify-between text-xs text-zinc-400 mb-1">
                    <span>Rendering… {progress}%</span>
                    <span>ETA ~{etaLeft}s</span>
                  </div>
                  <div className="w-full h-3 rounded-full bg-zinc-800 overflow-hidden">
                    <div
                      className="h-full bg-orange-500 transition-all"
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                </div>
              )}

              {downloadUrl && (
                <a
                  href={downloadUrl}
                  download={`auto-edit.${downloadExt}`}
                  className="block text-center px-4 py-3 rounded-lg bg-green-600 hover:bg-green-500 font-bold"
                >
                  ⬇ Download .{downloadExt}
                </a>
              )}

              <button
                onClick={reset}
                className="w-full text-xs px-3 py-2 rounded bg-zinc-800 hover:bg-zinc-700"
              >
                Start over
              </button>
            </div>

            <div className="bg-zinc-900/50 rounded-xl p-3 flex items-center justify-center">
              {config ? (
                <div className="w-full max-w-[260px]">
                  <Player
                    ref={playerRef}
                    component={EditComposition as any}
                    inputProps={inputProps}
                    durationInFrames={durationInFrames}
                    fps={FPS}
                    compositionWidth={WIDTH}
                    compositionHeight={HEIGHT}
                    style={{ width: "100%", borderRadius: 12 }}
                    controls
                    loop
                  />
                </div>
              ) : (
                <p className="text-zinc-600 text-sm">Building…</p>
              )}
            </div>
          </div>

          {/* built-in editor */}
          {config && (
            <Editor
              config={config}
              setConfig={setConfig}
              busy={exporting}
              onReexport={() => doExport(config)}
            />
          )}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------- built-in editor ----------
const TRANSITION_OPTS: TransitionSetting[] = [
  "vary",
  "chaos",
  "cut",
  "fade",
  "slide",
  "slideleft",
  "slideup",
  "slidedown",
  "zoomblur",
  "whip",
  "flip",
  "glitch",
];

const Editor: React.FC<{
  config: StyleConfig;
  setConfig: React.Dispatch<React.SetStateAction<StyleConfig | null>>;
  busy: boolean;
  onReexport: () => void;
}> = ({ config, setConfig, busy, onReexport }) => {
  const set = <K extends keyof StyleConfig>(k: K, v: StyleConfig[K]) =>
    setConfig((c) => (c ? { ...c, [k]: v } : c));

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="font-bold text-sm">🎛️ Tweak the edit (live preview)</h2>
        <button
          onClick={onReexport}
          disabled={busy}
          className="px-3 py-1.5 rounded bg-orange-600 hover:bg-orange-500 text-sm font-semibold disabled:opacity-40"
        >
          {busy ? "Rendering…" : "Re-render & Export"}
        </button>
      </div>

      <div className="grid sm:grid-cols-2 gap-4">
        {/* sliders */}
        <div className="space-y-3">
          <Slider
            label={`Cut duration — ${config.cutDuration.toFixed(2)}s`}
            min={0.2}
            max={3}
            step={0.05}
            value={config.cutDuration}
            onChange={(v) => set("cutDuration", v)}
          />
          <Slider
            label={`Zoom intensity — ${config.zoomIntensity.toFixed(2)}`}
            min={0}
            max={0.8}
            step={0.02}
            value={config.zoomIntensity}
            onChange={(v) => set("zoomIntensity", v)}
          />
          <Slider
            label={`Shake intensity — ${config.shakeIntensity.toFixed(0)}px`}
            min={0}
            max={60}
            step={1}
            value={config.shakeIntensity}
            onChange={(v) => set("shakeIntensity", v)}
          />
          <Slider
            label={`Max length — ${config.maxDuration > 0 ? config.maxDuration.toFixed(0) + "s" : "full audio"}`}
            min={0}
            max={60}
            step={1}
            value={config.maxDuration}
            onChange={(v) => set("maxDuration", v)}
          />
          <Slider
            label={`Transition length — ${config.transitionDuration.toFixed(2)}s`}
            min={0}
            max={1}
            step={0.02}
            value={config.transitionDuration}
            onChange={(v) => set("transitionDuration", v)}
          />
          <div>
            <label className="block text-xs text-zinc-400 mb-1">Transition</label>
            <select
              value={config.transition}
              onChange={(e) =>
                set("transition", e.target.value as TransitionSetting)
              }
              className="w-full rounded bg-zinc-800 border border-zinc-700 p-2 text-sm"
            >
              {TRANSITION_OPTS.map((t) => (
                <option key={t} value={t}>
                  {t === "vary"
                  ? "vary (all 6, cycled)"
                  : t === "chaos"
                  ? "chaos (random, all directions)"
                  : t}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* toggles */}
        <div className="grid grid-cols-2 gap-2 content-start">
          {([
            ["zoom", "Beat zoom"],
            ["shake", "Shake"],
            ["thunder", "⚡ Thunder"],
            ["vignette", "Vignette"],
            ["flash", "Flash"],
            ["grain", "Grain"],
          ] as [keyof StyleConfig, string][]).map(([key, label]) => (
            <button
              key={key}
              onClick={() => set(key, !config[key] as any)}
              className={`px-3 py-2 rounded text-sm font-medium border ${
                config[key]
                  ? "border-orange-500 bg-orange-500/15 text-orange-300"
                  : "border-zinc-700 bg-zinc-800 text-zinc-400"
              }`}
            >
              {config[key] ? "● " : "○ "}
              {label}
            </button>
          ))}
        </div>
      </div>
      <p className="text-xs text-zinc-600">
        Changes preview instantly. Hit Re-render to bake them into the download.
      </p>
    </div>
  );
};

const Slider: React.FC<{
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (v: number) => void;
}> = ({ label, min, max, step, value, onChange }) => (
  <div>
    <label className="block text-xs text-zinc-400 mb-1">{label}</label>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(parseFloat(e.target.value))}
      className="w-full accent-orange-500"
    />
  </div>
);

// ---------- small components ----------
const Stepper: React.FC<{ step: number }> = ({ step }) => {
  const labels = ["Images", "Audio", "Prompt", "Generate"];
  return (
    <div className="flex gap-2">
      {labels.map((l, i) => {
        const n = i + 1;
        const active = step === n;
        const done = step > n;
        return (
          <div
            key={l}
            className={`flex-1 rounded-lg px-3 py-2 text-xs font-semibold text-center border ${
              active
                ? "border-orange-500 bg-orange-500/10 text-orange-300"
                : done
                ? "border-green-700 bg-green-900/10 text-green-400"
                : "border-zinc-800 bg-zinc-900/40 text-zinc-500"
            }`}
          >
            {done ? "✓ " : `${n}. `}
            {l}
          </div>
        );
      })}
    </div>
  );
};

const DropZone: React.FC<{
  dragOver: boolean;
  setDragOver: (v: boolean) => void;
  onDrop: (e: React.DragEvent) => void;
  title: string;
  sub: string;
  accept: string;
  multiple: boolean;
  onPick: (files: File[]) => void;
}> = ({ dragOver, setDragOver, onDrop, title, sub, accept, multiple, onPick }) => (
  <div
    onDragOver={(e) => {
      e.preventDefault();
      setDragOver(true);
    }}
    onDragLeave={() => setDragOver(false)}
    onDrop={onDrop}
    className={`border-2 border-dashed rounded-xl p-10 text-center transition ${
      dragOver ? "border-orange-500 bg-orange-500/10" : "border-zinc-700 bg-zinc-900/50"
    }`}
  >
    <p className="text-lg font-semibold mb-1">{title}</p>
    <p className="text-zinc-500 text-sm mb-3">{sub}</p>
    <label className="inline-block px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 cursor-pointer text-sm">
      or browse
      <input
        type="file"
        multiple={multiple}
        accept={accept}
        className="hidden"
        onChange={(e) => e.target.files && onPick(Array.from(e.target.files))}
      />
    </label>
  </div>
);

const ProceedBar: React.FC<{
  disabled: boolean;
  onProceed: () => void;
  hint?: string;
  label?: string;
}> = ({ disabled, onProceed, hint, label }) => (
  <div className="flex-1 flex items-center gap-3">
    <button
      onClick={onProceed}
      disabled={disabled}
      className="flex-1 px-4 py-3 rounded-lg bg-orange-600 hover:bg-orange-500 font-bold disabled:opacity-40"
    >
      {label ?? "Proceed →"}
    </button>
    {hint && <span className="text-xs text-zinc-500 whitespace-nowrap">{hint}</span>}
  </div>
);

const BackBtn: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <button
    onClick={onClick}
    className="px-4 py-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 font-semibold"
  >
    ← Back
  </button>
);

const AiConsole: React.FC<{ log: LogLine[]; busy: boolean }> = ({ log, busy }) => {
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    boxRef.current?.scrollTo({ top: boxRef.current.scrollHeight });
  }, [log]);
  let lastAi = -1;
  for (let i = log.length - 1; i >= 0; i--)
    if (log[i].role === "ai") {
      lastAi = i;
      break;
    }
  return (
    <div
      ref={boxRef}
      className="h-48 overflow-y-auto rounded-lg bg-black border border-zinc-800 p-3 font-mono text-xs space-y-1"
    >
      {log.length === 0 && <div className="text-zinc-600">AI&gt; booting…</div>}
      {log.map((m, i) => (
        <div key={i}>
          {m.role === "ai" && <span className="text-orange-400">AI&gt; </span>}
          {m.role === "you" && <span className="text-sky-400">you&gt; </span>}
          {m.role === "sys" && <span className="text-zinc-600">· </span>}
          <span
            className={
              m.role === "ai"
                ? "text-orange-200 font-bold"
                : m.role === "you"
                ? "text-zinc-300"
                : "text-zinc-500"
            }
          >
            {i === lastAi ? <TypeOut text={m.text} /> : m.text}
          </span>
        </div>
      ))}
      {busy && (
        <div className="text-zinc-600">
          AI&gt; <span className="animate-pulse">▍ thinking…</span>
        </div>
      )}
    </div>
  );
};

const TypeOut: React.FC<{ text: string }> = ({ text }) => {
  const [n, setN] = useState(0);
  useEffect(() => {
    setN(0);
    const id = setInterval(() => {
      setN((c) => {
        if (c >= text.length) {
          clearInterval(id);
          return c;
        }
        return c + 1;
      });
    }, 28);
    return () => clearInterval(id);
  }, [text]);
  return <>{text.slice(0, n)}</>;
};

// recursively collect files from a dropped directory entry.
// readEntries() returns at most 100 entries per call, so loop until empty.
function walkEntry(entry: any, out: File[]): Promise<void> {
  return new Promise((resolve) => {
    if (entry.isFile) {
      entry.file(
        (f: File) => {
          out.push(f);
          resolve();
        },
        () => resolve()
      );
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      const collected: any[] = [];
      const readBatch = () => {
        reader.readEntries(
          async (entries: any[]) => {
            if (!entries.length) {
              await Promise.all(collected.map((e) => walkEntry(e, out)));
              resolve();
            } else {
              collected.push(...entries);
              readBatch();
            }
          },
          () => resolve()
        );
      };
      readBatch();
    } else resolve();
  });
}
