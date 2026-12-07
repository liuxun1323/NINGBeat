const CI = require('../public/game/js/chart-import.js');
const fs = require('fs');
const obj = JSON.parse(fs.readFileSync('phira-whiplash/7509410307467324.json', 'utf8'));
for (const lanes of [4, 2]) {
  const chart = CI.parse({ format: 'rpe', chart: obj }, lanes);
  const laneCount = [0, 0, 0, 0, 0, 0];
  chart.notes.forEach((n) => laneCount[n.lane]++);
  console.log(JSON.stringify({
    lanes: chart.lanes, bpm: chart.bpm, duration: chart.duration,
    notes: chart.notes.length, holds: chart.stats.hold,
    first: chart.notes.slice(0, 3), lastT: chart.notes[chart.notes.length - 1].t,
    laneCount, title: chart.title, artist: chart.artist,
  }));
}
