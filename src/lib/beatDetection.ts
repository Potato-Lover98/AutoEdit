// Simple amplitude-threshold beat detection over a decoded audio buffer.
// Returns beat times (seconds) and total audio duration.

export interface BeatAnalysis {
  beats: number[]; // seconds
  duration: number; // seconds
}

export async function decodeAudio(file: File): Promise<AudioBuffer> {
  const arrayBuf = await file.arrayBuffer();
  const Ctx =
    window.AudioContext || (window as any).webkitAudioContext;
  const ctx = new Ctx();
  const audioBuf = await ctx.decodeAudioData(arrayBuf);
  ctx.close();
  return audioBuf;
}

// Energy-based onset detection: split into windows, compute RMS, flag windows
// whose energy exceeds local average * sensitivity, with a refractory gap.
export function detectBeats(
  buffer: AudioBuffer,
  sensitivity = 1.3,
  minGap = 0.18
): BeatAnalysis {
  const data = buffer.getChannelData(0);
  const sampleRate = buffer.sampleRate;
  const windowSize = Math.floor(sampleRate * 0.02); // 20ms windows
  const energies: number[] = [];

  for (let i = 0; i < data.length; i += windowSize) {
    let sum = 0;
    const end = Math.min(i + windowSize, data.length);
    for (let j = i; j < end; j++) sum += data[j] * data[j];
    energies.push(Math.sqrt(sum / (end - i)));
  }

  // local average window ~1s
  const localWin = Math.floor(1 / 0.02);
  const beats: number[] = [];
  let lastBeat = -Infinity;

  for (let i = 0; i < energies.length; i++) {
    const start = Math.max(0, i - localWin);
    const end = Math.min(energies.length, i + localWin);
    let avg = 0;
    for (let k = start; k < end; k++) avg += energies[k];
    avg /= end - start;

    const t = (i * windowSize) / sampleRate;
    if (
      energies[i] > avg * sensitivity &&
      energies[i] > 0.01 &&
      t - lastBeat >= minGap
    ) {
      beats.push(t);
      lastBeat = t;
    }
  }

  // fallback: if too few beats, generate a steady grid
  if (beats.length < 4) {
    beats.length = 0;
    for (let t = 0; t < buffer.duration; t += 0.5) beats.push(t);
  }

  return { beats, duration: buffer.duration };
}
