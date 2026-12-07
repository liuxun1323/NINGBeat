const fs = require('fs');
const path = require('path');
const f = path.join(__dirname, '..', 'public', 'game', 'app.css');
let a = fs.readFileSync(f, 'utf8');
const before = (a.match(/rgba\(0,245,212,/g) || []).length;
a = a.split('rgba(0,245,212,').join('rgba(var(--accent-rgb),');
const after = (a.match(/rgba\(var\(--accent-rgb\),/g) || []).length;
fs.writeFileSync(f, a, 'utf8');
console.log('accent-rgba replaced:', before, '->', after, 'size', a.length);
