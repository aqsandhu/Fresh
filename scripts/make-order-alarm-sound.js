#!/usr/bin/env node
/* eslint-disable no-console */
// Makes admin-panel/public/sounds/new-order.wav — the new-order alarm of the
// admin panel. Synthesised here (no downloaded sound, so no licence question);
// the output is the same on every run:
//   node scripts/make-order-alarm-sound.js
//
// Two "ding-dong-DING" bells, 2.2 s, 22 050 Hz mono 16-bit (about 95 KB). The
// notes sit at 1–3 kHz, where the ear and small shop speakers are strongest,
// and the peaks are soft-clipped so the average level is high (loud).
const fs = require('fs');
const path = require('path');

const RATE = 22050;
const SECONDS = 2.2;
const OUT = path.join(__dirname, '../admin-panel/public/sounds/new-order.wav');

// [start s, frequency Hz, decay s]
const NOTES = [0, 1.1].flatMap((t) => [
  [t, 1318.5, 0.35],
  [t + 0.17, 1046.5, 0.35],
  [t + 0.34, 1568, 0.6],
]);
// [multiple of the note, level] — overtones make it a bell, not a beep.
const OVERTONES = [[1, 1], [2, 0.55], [2.76, 0.3], [4.1, 0.12]];

const total = Math.round(RATE * SECONDS);
const mix = new Float64Array(total);
for (const [start, freq, decay] of NOTES) {
  const from = Math.round(start * RATE);
  for (let i = from; i < total; i += 1) {
    const t = (i - from) / RATE;
    const envelope = Math.min(1, t / 0.004) * Math.exp(-t / decay);
    let v = 0;
    for (const [mult, level] of OVERTONES) v += level * Math.sin(2 * Math.PI * freq * mult * t);
    mix[i] += envelope * v;
  }
}

const data = Buffer.alloc(total * 2);
let peak = 0;
let squares = 0;
for (let i = 0; i < total; i += 1) {
  const fadeOut = Math.min(1, (total - i) / (0.05 * RATE)); // no click at the end
  const v = 0.95 * Math.tanh(1.8 * mix[i]) * fadeOut;
  peak = Math.max(peak, Math.abs(v));
  squares += v * v;
  data.writeInt16LE(Math.round(v * 32767), i * 2);
}

const header = Buffer.alloc(44);
header.write('RIFF', 0);
header.writeUInt32LE(36 + data.length, 4);
header.write('WAVEfmt ', 8);
header.writeUInt32LE(16, 16);
header.writeUInt16LE(1, 20); // PCM
header.writeUInt16LE(1, 22); // mono
header.writeUInt32LE(RATE, 24);
header.writeUInt32LE(RATE * 2, 28);
header.writeUInt16LE(2, 32);
header.writeUInt16LE(16, 34);
header.write('data', 36);
header.writeUInt32LE(data.length, 40);

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, Buffer.concat([header, data]));
console.log(`${OUT}: ${44 + data.length} bytes, peak ${peak.toFixed(2)}, rms ${Math.sqrt(squares / total).toFixed(2)}`);
