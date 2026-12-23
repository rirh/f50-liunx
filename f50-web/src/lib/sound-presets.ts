import type { SoundNote } from "@/lib/sound-engine";

function phrase(notes: number[], duration: number, gap: number, gain = 0.035): SoundNote[] {
  return notes.map((midi, i) => ({
    hz: 440 * 2 ** ((midi - 69) / 12),
    at: gap * i,
    ms: duration,
    atk: Math.min(8, duration * 0.08),
    gain: gain / Math.sqrt(i + 1),
    wave: "sine",
  }));
}

function sweep(hz: number, to: number, ms: number, gain = 0.034): SoundNote[] {
  return [{ hz, to, ms, gain, atk: ms * 0.12, glide: ms * 0.75, wave: "sine" }];
}

function strike(hz: number, ms: number, gain = 0.045): SoundNote[] {
  return [
    { hz, to: hz * 0.72, ms, gain, atk: 1, wave: "triangle", cut: hz * 2 },
    { hz: hz * 4, ms: Math.min(ms, 11), gain: gain * 0.6, noise: "bandpass", q: 2, atk: 0.7 },
  ];
}

export const SOUNDS = {
  tap: [
    { hz: 2200, ms: 6, gain: 0.09, noise: "bandpass", q: 1.4, atk: 0.5 },
    { hz: 420, to: 180, glide: 18, ms: 26, gain: 0.055, wave: "sine", atk: 1 },
  ],
  softTap: [
    { hz: 1650, ms: 5, gain: 0.055, noise: "bandpass", q: 1.8, atk: 0.5 },
    { hz: 320, to: 190, glide: 14, ms: 20, gain: 0.032, wave: "sine", atk: 1 },
  ],
  toggleOn: [
    { hz: 2600, ms: 5, gain: 0.08, noise: "bandpass", q: 1.2, atk: 0.5 },
    { hz: 480, to: 760, glide: 24, ms: 38, gain: 0.055, wave: "sine", atk: 1 },
    { hz: 1120, ms: 34, gain: 0.022, wave: "sine", at: 14, atk: 2 },
  ],
  toggleOff: [
    { hz: 1900, ms: 5, gain: 0.07, noise: "bandpass", q: 1.4, atk: 0.5 },
    { hz: 620, to: 360, glide: 24, ms: 36, gain: 0.05, wave: "sine", atk: 1 },
  ],
  tab: [
    { hz: 2400, ms: 5, gain: 0.065, noise: "bandpass", q: 1.6, atk: 0.5 },
    { hz: 560, to: 680, glide: 18, ms: 28, gain: 0.04, wave: "sine", cut: 2200, atk: 1 },
  ],
  copy: [
    { hz: 740, to: 880, glide: 20, ms: 55, gain: 0.045, wave: "sine", cut: 2800, atk: 2 },
    { hz: 1175, ms: 120, gain: 0.04, wave: "sine", cut: 3200, at: 48, atk: 3 },
    { hz: 3200, ms: 16, gain: 0.024, noise: "bandpass", q: 1.8, at: 48, atk: 1 },
  ],
  success: [
    { hz: 587.3, ms: 110, gain: 0.045, wave: "sine", cut: 2600, atk: 3 },
    { hz: 880, ms: 240, gain: 0.048, wave: "sine", cut: 3000, at: 68, atk: 4 },
    { hz: 1318.5, ms: 210, gain: 0.018, wave: "sine", at: 128, atk: 6 },
  ],
  error: [
    { hz: 210, to: 165, glide: 30, ms: 75, gain: 0.055, wave: "triangle", cut: 780, atk: 3 },
    { hz: 175, to: 130, glide: 36, ms: 95, gain: 0.05, wave: "triangle", cut: 680, at: 78, atk: 3 },
  ],
  pop: [
    { hz: 380, to: 720, glide: 26, ms: 42, gain: 0.052, wave: "sine", cut: 2000, atk: 2 },
    { hz: 1800, ms: 6, gain: 0.04, noise: "bandpass", q: 1.5, at: 4, atk: 0.5 },
  ],
  close: [
    { hz: 520, to: 260, glide: 28, ms: 42, gain: 0.042, wave: "sine", cut: 1400, atk: 2 },
  ],
  send: [
    { hz: 460, to: 920, glide: 48, ms: 78, gain: 0.045, wave: "sine", cut: 2400, atk: 3 },
    { hz: 2800, to: 4200, glide: 40, ms: 46, gain: 0.022, noise: "bandpass", q: 2.2, at: 8, atk: 6 },
  ],
  stepUp: [
    { hz: 2400, ms: 4, gain: 0.075, noise: "bandpass", q: 1.3, atk: 0.5 },
    { hz: 520, to: 620, glide: 14, ms: 22, gain: 0.042, wave: "sine", atk: 1 },
  ],
  stepDown: [
    { hz: 2000, ms: 4, gain: 0.07, noise: "bandpass", q: 1.3, atk: 0.5 },
    { hz: 440, to: 340, glide: 14, ms: 22, gain: 0.042, wave: "sine", atk: 1 },
  ],
  themeLight: [
    { hz: 523.25, to: 659.25, glide: 50, ms: 130, gain: 0.04, wave: "sine", cut: 2400, atk: 6 },
    { hz: 1046.5, ms: 180, gain: 0.024, wave: "sine", at: 48, atk: 8 },
  ],
  themeDark: [
    { hz: 659.25, to: 440, glide: 60, ms: 140, gain: 0.04, wave: "sine", cut: 1800, atk: 6 },
    { hz: 329.63, ms: 190, gain: 0.026, wave: "sine", at: 52, atk: 10 },
  ],
  reset: [
    { hz: 1800, ms: 5, gain: 0.06, noise: "bandpass", q: 1.5, atk: 0.5 },
    { hz: 540, to: 420, glide: 18, ms: 28, gain: 0.04, wave: "sine", atk: 1 },
    { hz: 420, to: 580, glide: 22, ms: 34, gain: 0.036, wave: "sine", at: 44, atk: 1 },
  ],
  slideGrab: [
    { hz: 1950, ms: 6, gain: 0.065, noise: "bandpass", q: 1.6, atk: 0.5 },
    { hz: 340, to: 480, glide: 22, ms: 34, gain: 0.048, wave: "sine", cut: 1800, atk: 2 },
  ],
  slideTick: [
    { hz: 2600, ms: 4, gain: 0.055, noise: "bandpass", q: 2.2, atk: 0.5 },
    { hz: 520, to: 460, glide: 12, ms: 18, gain: 0.032, wave: "sine", cut: 2200, atk: 1 },
  ],
  slideBack: [
    { hz: 1400, to: 620, glide: 130, ms: 145, gain: 0.032, noise: "bandpass", q: 1.4, atk: 14, lin: true },
    { hz: 460, to: 220, glide: 120, ms: 135, gain: 0.04, wave: "sine", cut: 1100, atk: 8 },
  ],
  slideConfirm: [
    { hz: 2800, ms: 6, gain: 0.075, noise: "bandpass", q: 1.4, atk: 0.5 },
    { hz: 587.3, to: 880, glide: 38, ms: 135, gain: 0.052, wave: "sine", cut: 2800, atk: 2 },
    { hz: 1174.7, ms: 210, gain: 0.034, wave: "sine", cut: 3400, at: 42, atk: 4 },
    { hz: 1760, ms: 180, gain: 0.016, wave: "sine", at: 86, atk: 6 },
  ],
  waveRipple: [
    { hz: 140, to: 260, glide: 140, ms: 340, gain: 0.048, wave: "sine", cut: 520, atk: 35 },
    { hz: 480, to: 2500, glide: 320, ms: 460, gain: 0.034, noise: "bandpass", q: 1.3, atk: 55, lin: true },
    { hz: 523.25, to: 659.25, glide: 120, ms: 300, gain: 0.03, wave: "sine", cut: 2400, at: 20, atk: 18 },
    { hz: 1046.5, ms: 220, gain: 0.022, wave: "sine", cut: 3600, at: 65, atk: 10 },
    { hz: 1318.5, ms: 240, gain: 0.018, wave: "sine", cut: 4000, at: 125, atk: 10 },
    { hz: 1568, ms: 260, gain: 0.015, wave: "sine", cut: 4200, at: 185, atk: 12 },
    { hz: 2093, ms: 240, gain: 0.012, wave: "sine", at: 245, atk: 12 },
    { hz: 2637, ms: 210, gain: 0.008, wave: "sine", at: 305, atk: 12 },
  ],
  glint: phrase([95, 102], 85, 11, 0.023),
  clack: strike(358, 58),
  dial: sweep(310, 1260, 330),
  crinkle: [0, 14, 42, 50, 76, 112].map((at, i): SoundNote => ({
    at, hz: 1550 + (i * 839) % 2100, ms: 26, gain: 0.038, noise: "bandpass", q: 1, atk: 1,
  })),
  toss: [{ hz: 1800, to: 520, noise: "bandpass", q: 1.1, ms: 180, gain: 0.036, atk: 33 }],
  till: phrase([88, 93, 100], 330, 65),
  paid: phrase([72, 79, 81], 246, 58),
  landed: phrase([65, 72, 77], 270, 81),
  plop: sweep(810, 220, 72),
  beacon: phrase([83, 90], 420, 102),
  drift: sweep(310, 240, 238),
  hush: sweep(440, 297, 104, 0.018),
  wisp: sweep(570, 840, 62, 0.018),
  sigh: sweep(332, 152, 160),
  perk: phrase([76, 83], 165, 37),
  purr: sweep(145, 163, 268),
  lull: phrase([60, 67], 278, 0, 0.021),
  whisk: sweep(486, 211, 128),
  buzz: strike(149, 129),
  bump: strike(238, 78),
  float: sweep(420, 502, 244, 0.023),
  glide: sweep(516, 308, 205),
  step: strike(390, 42),
  wander: phrase([62, 69, 74], 207, 58, 0.018),
  tick: strike(720, 34, 0.032),
  latch: strike(476, 55),
  hail: phrase([77, 84], 260, 95),
  drape: sweep(306, 164, 236),
  boot: phrase([53, 60, 65, 72], 298, 51),
  drone: phrase([45, 52], 393, 0, 0.022),
  agentWaiting: phrase([76, 81], 190, 143),
  agentDone: phrase([69, 76, 81], 251, 75),
  answerReady: phrase([79, 86], 177, 67, 0.026),
  dragStart: sweep(294, 455, 60),
  dragSnap: strike(543, 44),
  dragReorder: strike(669, 22, 0.026),
  dragReject: phrase([61, 57], 104, 62),
  undo: phrase([79, 72], 121, 46),
  voiceJoin: phrase([65, 72, 81], 232, 69),
  voiceLeave: phrase([81, 72, 65], 209, 69),
  uploadComplete: phrase([64, 71, 76], 219, 78),
  downloadComplete: phrase([83, 78, 71], 244, 79),
  cardPlace: [...sweep(403, 213, 79), ...strike(253, 54).map((note) => ({ ...note, at: 59 }))],
  notch: strike(482, 26, 0.03),
} satisfies Record<string, SoundNote[]>;

export type SoundName = keyof typeof SOUNDS;
export const SOUND_NAMES = Object.keys(SOUNDS) as SoundName[];
