import type { CrossfadeSettings, ServerMessage } from "../src/protocol";
import { attachAnalyser } from "./backdrop";
import { crossfadeSeconds, loopDistance, trackPosition } from "./timing";

/** Seek if playback drifts from the server position by more than this many seconds. */
const MAX_DRIFT_SECONDS = 1.5;
const DRIFT_CHECK_MS = 15_000;

export type TrackEvent = Omit<
  Extract<ServerMessage, { type: "track" }>,
  "type"
>;

/**
 * An audio element that plays one track. Each track gets a new deck, so a
 * track that is fading out is never reused for the next track.
 */
interface Deck {
  el: HTMLAudioElement;
  source: MediaElementAudioSourceNode;
  gain: GainNode;
  track: TrackEvent;
}

export interface PlaybackOptions {
  /** Returns the current server time in milliseconds. */
  serverNow: () => number;
  volume: number;
  /** Called when the audio context starts or stops running. */
  onStateChange: () => void;
}

/**
 * Plays the server's tracks in sync with the server clock and crossfades
 * between them.
 */
export class Playback {
  private readonly serverNow: () => number;
  private readonly onStateChange: () => void;
  private volume: number;
  private audioContext: AudioContext | undefined;
  private master: GainNode | undefined;
  /** The background visuals read the mix before the volume control. */
  private analyser: AnalyserNode | undefined;
  /** The deck that plays currentTrack, after its fade-in starts. */
  private activeDeck: Deck | undefined;
  private currentTrack: TrackEvent | undefined;
  private pendingTrack: TrackEvent | undefined;
  private trackGeneration = 0;
  private crossfade: CrossfadeSettings = {
    briefingToMissionSeconds: 8,
    upSeconds: 2,
    downSeconds: 8,
    rotationSeconds: 15,
  };

  constructor(options: PlaybackOptions) {
    this.serverNow = options.serverNow;
    this.volume = options.volume;
    this.onStateChange = options.onStateChange;
    setInterval(() => this.correctDrift(), DRIFT_CHECK_MS);
  }

  get isPlaying(): boolean {
    return this.audioContext?.state === "running";
  }

  setVolume(volume: number): void {
    this.volume = volume;
    if (this.master) {
      this.master.gain.value = volume;
    }
  }

  setCrossfade(settings: CrossfadeSettings): void {
    this.crossfade = settings;
  }

  /** Starts or resumes audio. Call from a user gesture. */
  start(): void {
    if (!this.ensureAudio()) {
      // resume() is asynchronous; try again once it settles.
      void this.audioContext?.resume().then(() => this.start());
      return;
    }
    const track = this.pendingTrack;
    this.pendingTrack = undefined;
    if (track) {
      void this.play(track);
    } else {
      // The decks kept running while the context was suspended.
      this.correctDrift();
    }
  }

  pause(): void {
    void this.audioContext?.suspend();
  }

  /**
   * Crossfades to the track. If audio is not running, the track plays on the
   * next call to start().
   */
  async play(event: TrackEvent): Promise<void> {
    const sameTrack =
      this.currentTrack?.url === event.url &&
      this.currentTrack?.startTime === event.startTime;
    if (sameTrack) {
      this.currentTrack = event;
      return;
    }
    const context = this.audioContext;
    if (!context || context.state !== "running") {
      this.pendingTrack = event;
      return;
    }
    const generation = ++this.trackGeneration;
    const fade = crossfadeSeconds(
      this.currentTrack?.category,
      event.category,
      event.rotated,
      this.crossfade,
    );
    const previous = this.currentTrack;
    this.currentTrack = event;

    if (event.url === null) {
      if (this.activeDeck) {
        this.retireDeck(this.activeDeck, context.currentTime, fade);
        this.activeDeck = undefined;
      }
      return;
    }

    const incoming = this.createDeck(context, event.url, event);
    try {
      await waitForMetadata(incoming.el);
    } catch (err) {
      console.error(err);
      disposeDeck(incoming);
      if (generation === this.trackGeneration) {
        this.currentTrack = previous;
      }
      return;
    }
    if (generation !== this.trackGeneration) {
      disposeDeck(incoming);
      return;
    }
    const duration = trackDuration(event, incoming.el);
    if (duration) {
      incoming.el.currentTime = this.positionOf(event, duration);
    }
    try {
      await incoming.el.play();
    } catch (err) {
      console.error(err);
      disposeDeck(incoming);
      return;
    }
    if (generation !== this.trackGeneration) {
      disposeDeck(incoming);
      return;
    }
    const start = context.currentTime;
    const trackGain = 10 ** (event.gainDb / 20);
    fadeTo(incoming, trackGain, start, fade);
    if (this.activeDeck) {
      this.retireDeck(this.activeDeck, start, fade);
    }
    this.activeDeck = incoming;
  }

  private ensureAudio(): boolean {
    if (!this.audioContext) {
      this.audioContext = new AudioContext();
      this.master = this.audioContext.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(this.audioContext.destination);
      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.85;
      attachAnalyser(this.analyser);
      this.audioContext.addEventListener("statechange", this.onStateChange);
    }
    if (this.audioContext.state === "suspended") {
      void this.audioContext.resume();
    }
    return this.audioContext.state === "running";
  }

  private createDeck(
    context: AudioContext,
    url: string,
    track: TrackEvent,
  ): Deck {
    const el = new Audio();
    el.loop = true;
    el.preload = "auto";
    el.src = url;
    const source = context.createMediaElementSource(el);
    const gain = context.createGain();
    gain.gain.value = 0;
    source.connect(gain).connect(this.master!);
    gain.connect(this.analyser!);
    return { el, source, gain, track };
  }

  /** Fades the deck out, then disposes of it. */
  private retireDeck(deck: Deck, start: number, seconds: number): void {
    fadeTo(deck, 0, start, seconds);
    setTimeout(() => disposeDeck(deck), seconds * 1000 + 100);
  }

  private positionOf(event: TrackEvent, duration: number): number {
    return trackPosition(event.startTime, this.serverNow(), duration);
  }

  private correctDrift(): void {
    // Use the deck's own track, not currentTrack. While the next track loads,
    // currentTrack is already the next track but activeDeck is still the old deck.
    if (!this.activeDeck) {
      return;
    }
    const { el, track: event } = this.activeDeck;
    if (el.paused) {
      return;
    }
    const duration = trackDuration(event, el);
    if (!duration) {
      return;
    }
    const expected = this.positionOf(event, duration);
    const drift = loopDistance(expected, el.currentTime, duration);
    if (drift > MAX_DRIFT_SECONDS) {
      el.currentTime = expected;
    }
  }
}

/** Stops the deck and releases its audio element. */
function disposeDeck(deck: Deck): void {
  deck.el.pause();
  deck.el.removeAttribute("src");
  deck.el.load();
  deck.source.disconnect();
  deck.gain.disconnect();
}

function fadeTo(
  deck: Deck,
  target: number,
  start: number,
  seconds: number,
): void {
  const gain = deck.gain.gain;
  gain.cancelScheduledValues(start);
  gain.setValueAtTime(gain.value, start);
  gain.linearRampToValueAtTime(target, start + Math.max(seconds, 0.05));
}

function waitForMetadata(el: HTMLAudioElement): Promise<void> {
  if (el.readyState >= HTMLMediaElement.HAVE_METADATA) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    el.addEventListener("loadedmetadata", () => resolve(), { once: true });
    el.addEventListener(
      "error",
      () => reject(new Error(`cannot load ${el.src}`)),
      { once: true },
    );
  });
}

function trackDuration(
  event: TrackEvent,
  el: HTMLAudioElement,
): number | undefined {
  if (event.duration) {
    return event.duration;
  }
  return Number.isFinite(el.duration) && el.duration > 0
    ? el.duration
    : undefined;
}
