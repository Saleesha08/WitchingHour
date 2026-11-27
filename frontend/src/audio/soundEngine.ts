import { ASSETS } from '../config/assets';
import { fxBus } from '../state/fxBus';
import type { FxEvent } from '../state/fxBus';
import { useSettingsStore } from '../state/settingsStore';

const MASTER_CEILING = 0.5;
/** Keeps the track under the sound effects. */
const MUSIC_LEVEL = 0.5;
/** Long enough for the music's fade-out to finish before it stops decoding. */
const MUSIC_PAUSE_DELAY_MS = 2000;
/** scream.mp3 is silent for its first 0.38s; skip most of that so she screams as she drops. */
const SCREAM_OFFSET_S = 0.3;
/** Peak volume of the scream (1 = as recorded). */
const SCREAM_LEVEL = 0.7;
/** How far into the scream (0-1) it starts fading; it reaches silence at the end. */
const SCREAM_FADE_FROM = 0.3;

/**
 * Effects are synthesised and the music comes from a file, which is only fetched once it is wanted.
 * The AudioContext is only created from a user gesture and sound starts muted, so nothing can play
 * on page load.
 */
class SoundEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sfx: GainNode | null = null;
  private music: GainNode | null = null;
  private musicTrack: HTMLAudioElement | null = null;
  private musicPause: ReturnType<typeof setTimeout> | null = null;
  private scream: AudioBuffer | null = null;

  init(): void {
    fxBus.subscribe((event) => this.onFx(event));
    useSettingsStore.subscribe(() => this.applySettings());
    // Browsers require a gesture before audio. Any click after unmuting will satisfy this.
    window.addEventListener('pointerdown', () => this.applySettings(), { passive: true });
  }

  /** Call directly from a click handler so the context is allowed to start. */
  unlock(): void {
    if (!this.ctx) this.build();
    void this.ctx?.resume();
    this.applySettings();
  }

  private build(): void {
    const AudioCtor = window.AudioContext;
    if (!AudioCtor) return;
    this.ctx = new AudioCtor();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(this.ctx.destination);
    this.sfx = this.ctx.createGain();
    this.sfx.connect(this.master);
    this.music = this.ctx.createGain();
    this.music.gain.value = 0;
    this.music.connect(this.master);
    this.loadScream();
  }

  /** Decoded up front so it starts on cue. If it fails, crashes keep the synthesised whistle. */
  private loadScream(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    fetch(ASSETS.scream)
      .then((response) => response.arrayBuffer())
      .then((data) => ctx.decodeAudioData(data))
      .then((buffer) => {
        this.scream = buffer;
      })
      .catch(() => undefined);
  }

  private playScream(delay: number): void {
    if (!this.ctx || !this.sfx || !this.scream) return;
    const source = this.ctx.createBufferSource();
    source.buffer = this.scream;
    const gain = this.ctx.createGain();
    const start = this.ctx.currentTime + delay;
    const length = this.scream.duration - SCREAM_OFFSET_S;
    // A soft start, then a long fade to silence instead of stopping at full volume.
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(SCREAM_LEVEL, start + 0.05);
    gain.gain.setValueAtTime(SCREAM_LEVEL, start + length * SCREAM_FADE_FROM);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    source.connect(gain).connect(this.sfx);
    source.start(start, SCREAM_OFFSET_S);
    source.stop(start + length + 0.05);
  }

  private applySettings(): void {
    const settings = useSettingsStore.getState();
    if (!this.ctx) {
      if (settings.muted) return;
      // Settings can load unmuted from a past visit. Wait for the gesture listener to get here.
      if (!navigator.userActivation?.hasBeenActive) return;
      this.build();
    }
    if (!this.ctx || !this.master || !this.sfx || !this.music) return;
    if (this.ctx.state === 'suspended' && !settings.muted) void this.ctx.resume();

    const now = this.ctx.currentTime;
    const master = settings.muted ? 0 : settings.masterVolume * MASTER_CEILING;
    this.master.gain.setTargetAtTime(master, now, 0.05);
    this.sfx.gain.setTargetAtTime(settings.sfxEnabled ? 1 : 0, now, 0.02);
    this.music.gain.setTargetAtTime(settings.musicEnabled ? MUSIC_LEVEL : 0, now, 0.6);
    this.syncMusic(!settings.muted && settings.musicEnabled);
  }

  /** Runs on every settings change and click, so it only acts when something needs to change. */
  private syncMusic(wanted: boolean): void {
    if (!wanted) {
      if (this.musicTrack && !this.musicTrack.paused && this.musicPause === null) {
        this.musicPause = setTimeout(() => {
          this.musicTrack?.pause();
          this.musicPause = null;
        }, MUSIC_PAUSE_DELAY_MS);
      }
      return;
    }
    if (this.musicPause !== null) {
      clearTimeout(this.musicPause);
      this.musicPause = null;
    }
    if (!this.musicTrack) {
      if (!this.ctx || !this.music) return;
      const track = new Audio(ASSETS.music.file);
      track.loop = true;
      track.addEventListener('timeupdate', () => {
        if (track.currentTime >= ASSETS.music.loopEndS) track.currentTime = ASSETS.music.loopStartS;
      });
      this.ctx.createMediaElementSource(track).connect(this.music);
      this.musicTrack = track;
    }
    // A blocked or failed start just stays silent, and the next click tries again.
    if (this.musicTrack.paused) void this.musicTrack.play().catch(() => undefined);
  }

  private tone(opts: {
    frequency: number;
    to?: number;
    duration: number;
    type?: OscillatorType;
    level?: number;
    delay?: number;
  }): void {
    if (!this.ctx || !this.sfx) return;
    const start = this.ctx.currentTime + (opts.delay ?? 0);
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = opts.type ?? 'sine';
    osc.frequency.setValueAtTime(opts.frequency, start);
    if (opts.to) osc.frequency.exponentialRampToValueAtTime(opts.to, start + opts.duration);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(opts.level ?? 0.3, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + opts.duration);
    osc.connect(gain).connect(this.sfx);
    osc.start(start);
    osc.stop(start + opts.duration + 0.02);
  }

  /** A held note sliding downwards with a slight wobble, timed to her fall after a crash. */
  private fallingWhistle(opts: { from: number; to: number; duration: number; level: number; delay: number }): void {
    if (!this.ctx || !this.sfx) return;
    const start = this.ctx.currentTime + opts.delay;
    const end = start + opts.duration;
    const osc = this.ctx.createOscillator();
    osc.frequency.setValueAtTime(opts.from, start);
    osc.frequency.exponentialRampToValueAtTime(opts.to, end);
    const wobble = this.ctx.createOscillator();
    const wobbleDepth = this.ctx.createGain();
    wobble.frequency.value = 6;
    wobbleDepth.gain.value = 35;
    wobble.connect(wobbleDepth).connect(osc.detune);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(opts.level, start + 0.08);
    gain.gain.setValueAtTime(opts.level, start + opts.duration * 0.8);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
    osc.connect(gain).connect(this.sfx);
    for (const node of [osc, wobble]) {
      node.start(start);
      node.stop(end + 0.02);
    }
  }

  private noiseBurst(duration: number, level: number): void {
    if (!this.ctx || !this.sfx) return;
    const samples = Math.floor(this.ctx.sampleRate * duration);
    const buffer = this.ctx.createBuffer(1, samples, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < samples; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / samples) ** 2;
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2600, this.ctx.currentTime);
    filter.frequency.exponentialRampToValueAtTime(180, this.ctx.currentTime + duration);
    const gain = this.ctx.createGain();
    gain.gain.value = level;
    source.connect(filter).connect(gain).connect(this.sfx);
    source.start();
  }

  private onFx(event: FxEvent): void {
    const { muted, sfxEnabled } = useSettingsStore.getState();
    if (muted || !sfxEnabled || !this.ctx) return;
    switch (event.type) {
      case 'bettingOpened':
        this.tone({ frequency: 523, duration: 0.2, type: 'triangle', level: 0.14 });
        this.tone({ frequency: 784, duration: 0.3, type: 'triangle', level: 0.12, delay: 0.1 });
        break;
      case 'countdownTick':
        this.tone({ frequency: event.seconds <= 1 ? 988 : 740, duration: 0.09, type: 'triangle', level: 0.14 });
        break;
      case 'betAccepted':
        this.tone({ frequency: 659, duration: 0.11, type: 'sine', level: 0.2 });
        this.tone({ frequency: 880, duration: 0.15, type: 'sine', level: 0.18, delay: 0.07 });
        break;
      case 'roundStarted':
        this.tone({ frequency: 180, to: 720, duration: 0.55, type: 'sawtooth', level: 0.07 });
        this.tone({ frequency: 880, duration: 0.3, type: 'triangle', level: 0.1, delay: 0.26 });
        break;
      case 'milestone':
        [784, 1047, 1319].forEach((frequency, i) => {
          this.tone({ frequency, duration: 0.22, type: 'triangle', level: 0.11, delay: i * 0.055 });
        });
        break;
      case 'cashOut':
        [659, 784, 988, 1319, 1568].forEach((frequency, i) => {
          this.tone({ frequency, duration: 0.3, type: 'sine', level: 0.17, delay: i * 0.065 });
        });
        break;
      case 'crash':
        this.noiseBurst(0.4, 0.32);
        this.tone({ frequency: 150, to: 42, duration: 0.45, type: 'sine', level: 0.42 });
        // She screams as she falls; the whistle only stands in if the recording isn't loaded.
        if (this.scream) this.playScream(0.12);
        else this.fallingWhistle({ from: 1100, to: 180, duration: 2.1, level: 0.09, delay: 0.12 });
        break;
    }
  }
}

export const soundEngine = new SoundEngine();
