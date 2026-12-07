'use strict';
const fs = require('fs');
const path = require('path');
const { exportPez, buildChart } = require('../tools/phira-export');

const dir = path.join(__dirname, 'phira-export-out');
fs.mkdirSync(dir, { recursive: true });

// 1x1 transparent PNG
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
fs.writeFileSync(path.join(dir, 'cover.png'), png);

// 1s 16-bit mono 44.1k silence WAV
const sr = 44100;
const samples = sr;
const data = Buffer.alloc(samples * 2);
const wav = Buffer.alloc(44 + data.length);
wav.write('RIFF', 0);
wav.writeUInt32LE(36 + data.length, 4);
wav.write('WAVE', 8);
wav.write('fmt ', 12);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(sr, 24);
wav.writeUInt32LE(sr * 2, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write('data', 36);
wav.writeUInt32LE(data.length, 40);
data.copy(wav, 44);
fs.writeFileSync(path.join(dir, 'song.wav'), wav);

const chart = {
  bpm: 120,
  duration: 1,
  lanes: 4,
  difficulty: 'normal',
  notes: [
    { t: 0.1, lane: 0, type: 'tap' },
    { t: 0.35, lane: 3, type: 'hold', dur: 0.2 },
    { t: 0.7, lane: 1, type: 'tap' },
  ],
};

const res = exportPez({
  chart,
  audioPath: path.join(dir, 'song.wav'),
  coverPath: path.join(dir, 'cover.png'),
  outPath: path.join(dir, 'test-normal.pez'),
  diff: 'normal',
  name: 'Export Test',
  artist: 'NING',
});

console.log(JSON.stringify(res, null, 2));
const built = buildChart(chart, { diff: 'normal', name: 'Export Test', composer: 'NING' });
console.log(JSON.stringify(built.judgeLineList[0].notes, null, 2));
