const fs = require('fs');
const j = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
let mn = 1e9, mx = -1e9, n = 0, types = {}, holds = 0;
for (const jl of j.judgeLineList || []) {
  const list = jl.notes || [];
  for (const nt of list) {
    if (nt.isFake) continue;
    mn = Math.min(mn, nt.positionX);
    mx = Math.max(mx, nt.positionX);
    types[nt.type] = (types[nt.type] || 0) + 1;
    if (nt.type === 2) holds++;
    n++;
  }
}
console.log(JSON.stringify({ n, mn, mx, types, holds, lines: (j.judgeLineList || []).length, bpm: j.BPMList, offset: j.META && j.META.offset, duration: j.META && j.META.duration }));
