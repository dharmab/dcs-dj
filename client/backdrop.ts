// Draws the blurred background layers from the playing audio: a spectrum of bars on the
// far layer and a waveform line on the near layer. Before audio starts, both show an
// idle wave. While audio is paused, both decay to silence.

const FRAME_MS = 1000 / 30;
/** Time constant of the decay to silence while audio is paused. */
const DECAY_MS = 250;
/** Canvases render below screen resolution because CSS blurs them. */
const RESOLUTION = 0.5;
const BAR_COUNT = 48;

const far = document.getElementById("wave-far") as HTMLCanvasElement;
const near = document.getElementById("wave-near") as HTMLCanvasElement;
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

let analyser: AnalyserNode | undefined;
let timeData = new Uint8Array(0);
let frequencyData = new Uint8Array(0);
/** Displayed waveform samples, -1 to 1. */
let wave = new Float32Array(0);
/** Displayed spectrum levels, 0 to 1. */
let spectrum = new Float32Array(0);
let lastFrame = 0;
let lastDraw = 0;

function resize(): void {
  for (const canvas of [far, near]) {
    canvas.width = Math.max(1, Math.floor(canvas.clientWidth * RESOLUTION));
    canvas.height = Math.max(1, Math.floor(canvas.clientHeight * RESOLUTION));
  }
}

function strokeColor(alpha: number): string {
  return `rgb(94 196 136 / ${alpha})`;
}

/** Returns sample i of n in the range -1 to 1, from the audio or an idle wave. */
function waveSample(i: number, n: number, time: number): number {
  if (analyser) {
    const index = Math.floor((i / n) * wave.length);
    return wave[index] ?? 0;
  }
  const x = i / n;
  return (
    0.25 * Math.sin(x * 9 + time / 900) + 0.1 * Math.sin(x * 23 - time / 600)
  );
}

/** Returns bar i of n in the range 0 to 1, from the audio or an idle pattern. */
function barLevel(i: number, n: number, time: number): number {
  if (analyser) {
    // Use the lower two thirds of the spectrum, where music has most of its energy.
    const index = Math.floor((i / n) * spectrum.length * 0.66);
    return spectrum[index] ?? 0;
  }
  return 0.25 + 0.15 * Math.sin(i * 0.7 + time / 1200);
}

function drawFar(time: number): void {
  const context = far.getContext("2d");
  if (!context) {
    return;
  }
  const { width, height } = far;
  context.clearRect(0, 0, width, height);
  const slot = width / BAR_COUNT;
  context.fillStyle = strokeColor(0.9);
  for (let i = 0; i < BAR_COUNT; i++) {
    const level = barLevel(i, BAR_COUNT, time);
    const barHeight = level * height * 0.6;
    context.fillRect(
      i * slot + slot * 0.2,
      (height - barHeight) / 2,
      slot * 0.6,
      barHeight,
    );
  }
}

function drawNear(time: number): void {
  const context = near.getContext("2d");
  if (!context) {
    return;
  }
  const { width, height } = near;
  context.clearRect(0, 0, width, height);
  context.strokeStyle = strokeColor(1);
  context.lineWidth = 2;
  context.beginPath();
  const points = Math.min(width, 512);
  for (let i = 0; i <= points; i++) {
    const x = (i / points) * width;
    const y = height / 2 + waveSample(i, points, time) * height * 0.4;
    if (i === 0) {
      context.moveTo(x, y);
    } else {
      context.lineTo(x, y);
    }
  }
  context.stroke();
}

/** Copies the analyser output into the displayed values. */
function readAnalyser(node: AnalyserNode): void {
  node.getByteTimeDomainData(timeData);
  node.getByteFrequencyData(frequencyData);
  for (let i = 0; i < wave.length; i++) {
    wave[i] = ((timeData[i] ?? 128) - 128) / 128;
  }
  for (let i = 0; i < spectrum.length; i++) {
    spectrum[i] = (frequencyData[i] ?? 0) / 255;
  }
}

/** Scales the displayed values toward zero. A suspended analyser repeats its last output. */
function decay(elapsedMs: number): void {
  const factor = reducedMotion.matches ? 0 : Math.exp(-elapsedMs / DECAY_MS);
  for (let i = 0; i < wave.length; i++) {
    wave[i]! *= factor;
  }
  for (let i = 0; i < spectrum.length; i++) {
    spectrum[i]! *= factor;
  }
}

function draw(time: number): void {
  if (analyser) {
    const audioIsRunning = analyser.context.state === "running";
    if (audioIsRunning) {
      readAnalyser(analyser);
    } else {
      decay(time - lastDraw);
    }
  }
  lastDraw = time;
  drawFar(time);
  drawNear(time);
}

function frame(time: number): void {
  if (!reducedMotion.matches) {
    requestAnimationFrame(frame);
  }
  if (time - lastFrame < FRAME_MS) {
    return;
  }
  lastFrame = time;
  draw(time);
}

/** Starts drawing from an analyser connected to the audio output. */
export function attachAnalyser(node: AnalyserNode): void {
  analyser = node;
  timeData = new Uint8Array(node.fftSize);
  frequencyData = new Uint8Array(node.frequencyBinCount);
  wave = new Float32Array(node.fftSize);
  spectrum = new Float32Array(node.frequencyBinCount);
  if (reducedMotion.matches) {
    draw(performance.now());
    // Without the animation loop, redraw when audio pauses or resumes.
    node.context.addEventListener("statechange", () => {
      draw(performance.now());
    });
  }
}

resize();
window.addEventListener("resize", () => {
  resize();
  draw(performance.now());
});
requestAnimationFrame(frame);
