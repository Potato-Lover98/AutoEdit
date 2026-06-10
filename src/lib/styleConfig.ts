// Maps a free-text prompt to a Remotion-friendly style config.

// 6 real transitions (+ "cut" = none). "vary" cycles through all 6 per shot.
export type TransitionKind =
  | "cut"
  | "fade"
  | "slide"
  | "slideleft"
  | "slideup"
  | "slidedown"
  | "zoomblur"
  | "whip"
  | "flip"
  | "glitch";

// "vary" cycles the pool in order; "chaos" picks randomly per shot (incl. directions)
export type TransitionSetting = TransitionKind | "vary" | "chaos";

// pool cycled when transition === "vary"
export const TRANSITION_POOL: TransitionKind[] = [
  "fade",
  "slide",
  "zoomblur",
  "whip",
  "flip",
  "glitch",
];

// chaos pool adds all 4 slide directions
export const CHAOS_POOL: TransitionKind[] = [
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

function seededRand(seed: number): number {
  const x = Math.sin(seed * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

// resolve the transition for a given shot index
export function shotTransition(
  setting: TransitionSetting,
  index: number
): TransitionKind {
  if (setting === "vary")
    return TRANSITION_POOL[index % TRANSITION_POOL.length];
  if (setting === "chaos")
    return CHAOS_POOL[Math.floor(seededRand(index + 1) * CHAOS_POOL.length)];
  return setting;
}

export interface StyleConfig {
  cutDuration: number; // seconds per image (fast cuts -> small)
  zoom: boolean; // beat-synced scale interpolation
  zoomIntensity: number; // extra scale on zoom (e.g. 0.25 = up to 1.25x)
  shake: boolean; // random position offset
  shakeIntensity: number; // px max offset
  vignette: boolean; // dark vignette overlay
  flash: boolean; // white flash on beat
  grain: boolean; // film grain overlay
  thunder: boolean; // lightning strobe + punch on strong beats (built-in)
  transition: TransitionSetting; // "vary", "chaos", or a fixed kind
  transitionDuration: number; // seconds of transition
  maxDuration: number; // seconds cap for the short; 0 = full audio length
}

export const DEFAULT_CONFIG: StyleConfig = {
  cutDuration: 1.0,
  zoom: false,
  zoomIntensity: 0.2,
  shake: false,
  shakeIntensity: 14,
  vignette: false,
  flash: false,
  grain: false,
  thunder: false,
  transition: "vary",
  transitionDuration: 0.18,
  maxDuration: 0,
};

export function parsePrompt(prompt: string): StyleConfig {
  const p = prompt.toLowerCase();
  const cfg: StyleConfig = { ...DEFAULT_CONFIG };

  if (/(fast|quick|rapid|snappy)\s*cuts?|fast/.test(p)) cfg.cutDuration = 0.5;
  if (/(slow|long)\s*cuts?|slow/.test(p)) cfg.cutDuration = 1.8;
  if (/(super|ultra|machine\s*gun|hyper)/.test(p)) cfg.cutDuration = 0.3;

  if (/zoom|punch|push\s*in/.test(p)) cfg.zoom = true;
  if (/(hard|aggressive|intense)\s*zoom|big zoom/.test(p)) cfg.zoomIntensity = 0.4;

  if (/shake|jitter|rumble|earthquake/.test(p)) cfg.shake = true;
  if (/(hard|violent|heavy)\s*shake/.test(p)) cfg.shakeIntensity = 28;

  if (/vignette|dark|moody|cinematic/.test(p)) cfg.vignette = true;
  if (/flash|strobe|hit/.test(p)) cfg.flash = true;
  if (/grain|noise|film|vhs|retro/.test(p)) cfg.grain = true;

  if (/thunder|lightning|storm|epic|hype/.test(p)) {
    cfg.thunder = true;
    cfg.zoom = true;
    cfg.shake = true;
  }

  // max length: "max 20s", "20 seconds max", "keep it under 30 sec"…
  const dur = p.match(/(?:max(?:imum)?|under|cap|limit)?\s*(\d{1,3})\s*(?:s\b|sec(?:ond)?s?)\s*(?:max(?:imum)?|cap|long)?/);
  if (dur && /max|under|cap|limit|long|short/.test(p)) {
    cfg.maxDuration = parseInt(dur[1], 10);
  }

  // transitions: a specific keyword pins one; otherwise stays "vary"
  if (/chaos|chaotic|crazy|wild|all directions|every direction/.test(p))
    cfg.transition = "chaos";
  else if (/whip|whoosh/.test(p)) cfg.transition = "whip";
  else if (/glitch|datamosh|vhs/.test(p)) cfg.transition = "glitch";
  else if (/flip|rotate|3d/.test(p)) cfg.transition = "flip";
  else if (/zoom\s*blur|blur\s*transition|spin/.test(p)) cfg.transition = "zoomblur";
  else if (/slide|swipe/.test(p)) {
    if (/left/.test(p)) cfg.transition = "slideleft";
    else if (/up/.test(p)) cfg.transition = "slideup";
    else if (/down/.test(p)) cfg.transition = "slidedown";
    else cfg.transition = "slide";
  }
  else if (/fade|dissolve|crossfade/.test(p)) cfg.transition = "fade";
  else if (/vary|varied|mix|random|different/.test(p)) cfg.transition = "vary";

  return cfg;
}

// Merge a partial config (e.g. from the LLM) onto defaults safely.
export function coerceConfig(partial: Partial<StyleConfig>): StyleConfig {
  const valid: TransitionSetting[] = [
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
  return {
    ...DEFAULT_CONFIG,
    ...partial,
    cutDuration: clamp(partial.cutDuration ?? DEFAULT_CONFIG.cutDuration, 0.2, 4),
    zoomIntensity: clamp(partial.zoomIntensity ?? DEFAULT_CONFIG.zoomIntensity, 0, 0.8),
    shakeIntensity: clamp(partial.shakeIntensity ?? DEFAULT_CONFIG.shakeIntensity, 0, 60),
    transitionDuration: clamp(
      partial.transitionDuration ?? DEFAULT_CONFIG.transitionDuration,
      0,
      1
    ),
    maxDuration: clamp(partial.maxDuration ?? DEFAULT_CONFIG.maxDuration, 0, 300),
    transition: valid.includes(partial.transition as TransitionSetting)
      ? (partial.transition as TransitionSetting)
      : DEFAULT_CONFIG.transition,
  };
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}
