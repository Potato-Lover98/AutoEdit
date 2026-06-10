// Groq-powered AI edit director. Turns a free-text prompt into a StyleConfig.
// OpenAI-compatible Chat Completions endpoint.

import { StyleConfig, coerceConfig, parsePrompt } from "./styleConfig";

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const API_KEY = import.meta.env.VITE_GROQ_API_KEY as string | undefined;
const MODEL =
  (import.meta.env.VITE_GROQ_MODEL as string | undefined) ||
  "llama-3.3-70b-versatile";

export function groqAvailable(): boolean {
  return !!API_KEY;
}

const SYSTEM = `You are a hyped viral short-form video editor AI.
Given a user's description of the edit style, output ONLY a JSON object:
{
  "commentary": short punchy hype line, first person, like "LET'S GO — fast cuts and thunder it is 🔥" (max 18 words),
  "cutDuration": number (seconds per image, 0.2-4; fast/hype = 0.3-0.5),
  "zoom": boolean,
  "zoomIntensity": number (0-0.8),
  "shake": boolean,
  "shakeIntensity": number (0-60 px),
  "vignette": boolean,
  "flash": boolean,
  "grain": boolean,
  "thunder": boolean (lightning strobe + punch on strong beats),
  "transition": one of "vary" | "chaos" | "cut" | "fade" | "slide" | "slideleft" | "slideup" | "slidedown" | "zoomblur" | "whip" | "flip" | "glitch" (prefer "vary" so cuts cycle 6 transitions; "chaos" = random per cut including slides from all 4 directions — use when user says chaotic/wild/random directions; "slide" comes from the right, slideleft/slideup/slidedown from other sides),
  "transitionDuration": number (0-1 seconds),
  "maxDuration": number (max length of the short in seconds, e.g. 10/20/30 if the user asks; 0 = use full audio length. Never invent one if not asked.)
}
Pick values that match the vibe. Output JSON only, no prose, no markdown fences.`;

export interface DirectorResult {
  config: StyleConfig;
  commentary: string;
  source: "groq" | "local";
  raw?: string;
}

function localCommentary(cfg: StyleConfig): string {
  const bits: string[] = [];
  bits.push(cfg.cutDuration <= 0.5 ? "fast cuts" : "smooth cuts");
  if (cfg.thunder) bits.push("⚡thunder");
  if (cfg.zoom) bits.push("beat zoom");
  if (cfg.shake) bits.push("shake");
  if (cfg.transition !== "cut") bits.push(cfg.transition);
  return `LET'S GO — ${bits.join(", ")}. Cooking it now 🔥`;
}

export async function directEdit(prompt: string): Promise<DirectorResult> {
  if (!API_KEY) {
    const config = parsePrompt(prompt);
    return { config, commentary: localCommentary(config), source: "local" };
  }

  const res = await fetch(GROQ_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${API_KEY}`,
    },
    body: JSON.stringify({
      model: MODEL,
      temperature: 0.7,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: prompt || "energetic viral edit" },
      ],
    }),
  });

  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`Groq ${res.status}: ${txt.slice(0, 200)}`);
  }

  const data = await res.json();
  const content: string = data.choices?.[0]?.message?.content ?? "{}";
  let parsed: Partial<StyleConfig> & { commentary?: string } = {};
  try {
    parsed = JSON.parse(content);
  } catch {
    parsed = parsePrompt(prompt);
  }
  const config = coerceConfig(parsed);
  const commentary =
    typeof parsed.commentary === "string" && parsed.commentary.trim()
      ? parsed.commentary.trim()
      : localCommentary(config);
  return { config, commentary, source: "groq", raw: content };
}
