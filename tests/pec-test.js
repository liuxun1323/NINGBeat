const CI = require('../public/game/js/chart-import.js');
const pec = `0
bp 0 120
n1 0 2 1024 0 0
n2 0 4 8 1024 0 0
n3 0 6 0 0 0
`;
for (const lanes of [4, 2]) {
  const c = CI.parsePec(pec, lanes);
  console.log(JSON.stringify({ lanes, bpm: c.bpm, notes: c.notes }));
}
