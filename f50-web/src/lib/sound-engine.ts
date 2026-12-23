export type SoundNote = {
  hz: number;
  to?: number;
  glide?: number;
  ms: number;
  gain?: number;
  wave?: OscillatorType;
  cut?: number;
  at?: number;
  atk?: number;
  noise?: "bandpass" | "lowpass";
  q?: number;
  lin?: true;
};

const noiseBuffers = new WeakMap<BaseAudioContext, AudioBuffer>();

function getNoiseBuffer(context: BaseAudioContext) {
  let buffer = noiseBuffers.get(context);
  if (!buffer) {
    buffer = context.createBuffer(
      1,
      Math.floor(context.sampleRate * 2),
      context.sampleRate,
    );
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    noiseBuffers.set(context, buffer);
  }
  return buffer;
}

export function scheduleSound(
  context: BaseAudioContext,
  notes: readonly SoundNote[],
  when: number,
  volume = 1,
  pitch = 1,
) {
  if (!(volume > 0) || !(pitch > 0)) return;
  for (const note of notes) {
    const start = when + (note.at ?? 0) / 1000;
    const end = start + note.ms / 1000;
    const glideEnd = note.glide ? start + note.glide / 1000 : end;

    let source: AudioScheduledSourceNode;
    let head: AudioNode;

    if (note.noise) {
      const bufferSource = context.createBufferSource();
      bufferSource.buffer = getNoiseBuffer(context);
      bufferSource.loop = true;
      const filter = context.createBiquadFilter();
      filter.type = note.noise;
      filter.frequency.setValueAtTime(note.hz * pitch, start);
      if (note.to) {
        filter.frequency.exponentialRampToValueAtTime(note.to * pitch, glideEnd);
      }
      if (note.q !== undefined) filter.Q.value = note.q;
      bufferSource.connect(filter);
      source = bufferSource;
      head = filter;
    } else {
      const osc = context.createOscillator();
      osc.type = note.wave ?? "sine";
      osc.frequency.setValueAtTime(note.hz * pitch, start);
      if (note.to) {
        osc.frequency.exponentialRampToValueAtTime(note.to * pitch, glideEnd);
      }
      source = osc;
      head = osc;
    }

    // ramp up from near zero to avoid an audible click at note onset
    const gain = context.createGain();
    const attack = Math.min((note.atk ?? 4) / 1000, (note.ms / 1000) * 0.6);
    const peak = Math.max(0.0002, (note.gain ?? 0.05) * volume);
    gain.gain.setValueAtTime(0.0001, start);
    if (note.lin) gain.gain.linearRampToValueAtTime(peak, start + attack);
    else gain.gain.exponentialRampToValueAtTime(peak, start + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);

    let tail: AudioNode = head;
    if (note.cut) {
      const lowpass = context.createBiquadFilter();
      lowpass.type = "lowpass";
      lowpass.frequency.value = note.cut;
      head.connect(lowpass);
      tail = lowpass;
    }

    tail.connect(gain).connect(context.destination);

    if (note.noise) {
      (source as AudioBufferSourceNode).start(start, Math.random() * 1.5);
    } else {
      source.start(start);
    }
    source.stop(end + 0.02);
  }
}

