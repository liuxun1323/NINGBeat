import fs from 'node:fs';
const pool = JSON.parse(fs.readFileSync('dataset/manifest-pool1000.json', 'utf8'));
console.log('n=', pool.length);
const tags = {};
for (const c of pool) for (const t of c.tags || []) tags[t] = (tags[t] || 0) + 1;
console.log('tags:', Object.entries(tags).sort((a, b) => b[1] - a[1]).slice(0, 25));
const diff = pool.map((c) => c.difficulty).filter((d) => typeof d === 'number');
console.log('difficulty min/median/max=', Math.min(...diff), diff.sort((a,b)=>a-b)[Math.floor(diff.length/2)], Math.max(...diff));
const noFile = pool.filter((c) => !c.file).length;
console.log('noFile=', noFile);
const dup = new Set(); const dups = [];
for (const c of pool) { const k = (c.composer||'').toLowerCase()+'|'+(c.name||'').toLowerCase(); if (dup.has(k)) dups.push(k); dup.add(k); }
console.log('dups=', dups.length);
