// Runs after electron-builder packs the app: flips Electron "fuses" inside the .exe.
// Fuses are one-way switches baked into the binary - they can't be turned back on with flags.
const path = require('path');
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');

exports.default = async function (context) {
  const exe = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  await flipFuses(exe, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,                          // ELECTRON_RUN_AS_NODE can't turn the app into a plain Node.js shell
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false, // NODE_OPTIONS can't inject code
    [FuseV1Options.EnableNodeCliInspectArguments]: false,       // --inspect debugger flags are ignored
    [FuseV1Options.OnlyLoadAppFromAsar]: true,                  // only runs code from app.asar, not a swapped-in folder
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true, // refuses to start if app.asar was modified
    [FuseV1Options.EnableCookieEncryption]: true,               // cookies encrypted at rest
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: false     // file:// pages get no extra powers
  });
  console.log('Fuses flipped on', exe);
};
