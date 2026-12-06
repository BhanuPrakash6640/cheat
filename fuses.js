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
    // EnableEmbeddedAsarIntegrityValidation left OFF: when built on Linux, the integrity record is stored as
    // "resources/app.asar" but Windows looks for "resources\\app.asar" and refuses to start. Enable it when building on Windows.
    [FuseV1Options.EnableCookieEncryption]: true,               // cookies encrypted at rest
    // GrantFileProtocolExtraPrivileges left ON (default): our UI is loaded from file://, and turning it
    // off left the transparent window blank = an invisible app running in the background.
  });
  console.log('Fuses flipped on', exe);
};
