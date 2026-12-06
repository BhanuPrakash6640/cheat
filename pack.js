// Packs ONLY the app files (config.json with your API key is deliberately LEFT OUT) into an .asar (like a real shipped Electron app),
// skipping node_modules (which holds the ~200MB Electron binary).
const asar = require('@electron/asar');
const fs = require('fs');
const path = require('path');

const files = ['package.json', 'main.js', 'preload.js', 'index.html', 'renderer.js'];
const buildDir = path.join(__dirname, 'build');

fs.rmSync(buildDir, { recursive: true, force: true });
fs.mkdirSync(buildDir);
for (const f of files) fs.copyFileSync(path.join(__dirname, f), path.join(buildDir, f));

asar.createPackage(buildDir, path.join(__dirname, 'app.asar')).then(() => {
  console.log('Packed -> app.asar');
});
