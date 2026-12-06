// Extracts app.asar -> reversed/  (this is step 1 of reversing any Electron app)
const asar = require('@electron/asar');
const fs = require('fs');
const path = require('path');

const out = path.join(__dirname, 'reversed');
fs.rmSync(out, { recursive: true, force: true });
asar.extractAll(path.join(__dirname, 'app.asar'), out);

console.log('Files inside app.asar:');
asar.listPackage(path.join(__dirname, 'app.asar')).forEach(f => console.log('  ' + f));
console.log('Extracted -> reversed/');
