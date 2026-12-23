import { scheduleSound, type SoundNote } from "@/lib/sound-engine";
import { isSoundEnabled } from "@/lib/sound-preferences";

export type PlaySoundOptions = {
  volume?: number;
  pitch?: number;
  echo?: number;
  force?: boolean;
};

export function renderNotes(context: BaseAudioContext, notes: readonly SoundNote[], at: number, options: PlaySoundOptions) {
  const volume = Math.max(0, Math.min(2, options.volume ?? 1));
  const pitch = Math.max(0.15, Math.min(4, options.pitch ?? 1));
  scheduleSound(context, notes, at, volume, pitch);
  if (options.echo && options.echo > 0) {
    scheduleSound(context, notes, at + 0.095, volume * 0.28 * Math.min(1, options.echo), pitch * 0.99);
  }
}

let audioContext: AudioContext | null = null;

export function playNotes(notes: readonly SoundNote[], options: PlaySoundOptions = {}) {
  if (typeof window === "undefined") return;
  if (!options.force && !isSoundEnabled()) return;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctor) return;
  try {
    if (!audioContext || audioContext.state === "closed") audioContext = new Ctor();
    if (audioContext.state === "suspended") void audioContext.resume().catch(() => {});
    renderNotes(audioContext, notes, audioContext.currentTime + 0.005, options);
  } catch {
    // audio playback is optional and may be blocked before a user gesture
  }
}
