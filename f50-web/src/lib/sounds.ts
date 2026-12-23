import { SOUNDS, type SoundName } from "@/lib/sound-presets";
import { playNotes, renderNotes, type PlaySoundOptions } from "@/lib/sound-player";

export { SOUNDS, SOUND_NAMES, type SoundName } from "@/lib/sound-presets";
export { scheduleSound, type SoundNote } from "@/lib/sound-engine";
export { isSoundEnabled, setSoundEnabled, toggleSound, subscribeSoundEnabled } from "@/lib/sound-preferences";
export type { PlaySoundOptions } from "@/lib/sound-player";

export function playSound(name: SoundName, options: PlaySoundOptions = {}) {
  playNotes(SOUNDS[name], options);
}

export function renderSound(context: BaseAudioContext, name: SoundName, at: number, options: PlaySoundOptions) {
  renderNotes(context, SOUNDS[name], at, options);
}

export function createTickFeedback(interval = 42) {
  let previous: number | undefined;
  let time = -Infinity;
  return (index: number, pitch = 1, volume = 0.38) => {
    const now = performance.now();
    if (previous === index || now - time < interval) return;
    previous = index;
    time = now;
    playSound("slideTick", { pitch, volume });
  };
}
