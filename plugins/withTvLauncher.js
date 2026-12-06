// Shows PhenoPlayer in Android TV / projector launchers and marks touch as optional (remote-only devices).
const { withAndroidManifest } = require('expo/config-plugins');

module.exports = function withTvLauncher(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    manifest['uses-feature'] = manifest['uses-feature'] || [];
    for (const name of ['android.hardware.touchscreen', 'android.software.leanback']) {
      if (!manifest['uses-feature'].some((f) => f.$['android:name'] === name)) {
        manifest['uses-feature'].push({ $: { 'android:name': name, 'android:required': 'false' } });
      }
    }
    const app = manifest.application[0];
    app.$['android:requestLegacyExternalStorage'] = 'true';
    const main = app.activity.find((a) => a.$['android:name'] === '.MainActivity');
    if (main) {
      const filter = main['intent-filter'].find((f) => (f.action || []).some((a) => a.$['android:name'] === 'android.intent.action.MAIN'));
      if (filter && !filter.category.some((c) => c.$['android:name'] === 'android.intent.category.LEANBACK_LAUNCHER')) {
        filter.category.push({ $: { 'android:name': 'android.intent.category.LEANBACK_LAUNCHER' } });
      }
    }
    return cfg;
  });
};
