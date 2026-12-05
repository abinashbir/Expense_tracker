const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withMainApplication,
  withDangerousMod,
} = require('expo/config-plugins');

const SMS_RECEIVER_NAME = '.sms.SmsBroadcastReceiver';
const SMS_PERMISSIONS = [
  'android.permission.READ_SMS',
  'android.permission.RECEIVE_SMS',
];

function withSmsManifest(config) {
  return withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;

    manifest['uses-permission'] = manifest['uses-permission'] || [];
    for (const permission of SMS_PERMISSIONS) {
      const exists = manifest['uses-permission'].some(
        (item) => item?.$?.['android:name'] === permission
      );
      if (!exists) {
        manifest['uses-permission'].push({
          $: { 'android:name': permission },
        });
      }
    }

    const application = manifest.application?.[0];
    if (application) {
      application.receiver = application.receiver || [];
      const hasReceiver = application.receiver.some(
        (item) => item?.$?.['android:name'] === SMS_RECEIVER_NAME
      );
      if (!hasReceiver) {
        application.receiver.push({
          $: {
            'android:name': SMS_RECEIVER_NAME,
            'android:exported': 'true',
            'android:permission': 'android.permission.BROADCAST_SMS',
          },
          'intent-filter': [
            {
              $: { 'android:priority': '999' },
              action: [
                {
                  $: { 'android:name': 'android.provider.Telephony.SMS_RECEIVED' },
                },
              ],
            },
          ],
        });
      }
    }

    return mod;
  });
}

function withSmsMainApplication(config) {
  return withMainApplication(config, (mod) => {
    let contents = mod.modResults.contents;
    const pkg = config.android?.package || 'com.abinashbir.ExpenseTracker';
    const importLine = `import ${pkg}.sms.SmsTrackingPackage`;

    if (!contents.includes(importLine)) {
      contents = contents.replace(
        'import expo.modules.ApplicationLifecycleDispatcher',
        `${importLine}\nimport expo.modules.ApplicationLifecycleDispatcher`
      );
    }

    if (!contents.includes('add(SmsTrackingPackage())')) {
      contents = contents.replace(
        /PackageList\(this\)\.packages\.apply\s*\{([\s\S]*?)\}/,
        (match, inner) => {
          return `PackageList(this).packages.apply {${inner}          add(SmsTrackingPackage())\n        }`;
        }
      );
    }

    mod.modResults.contents = contents;
    return mod;
  });
}

function withSmsKotlinSources(config) {
  return withDangerousMod(config, [
    'android',
    async (mod) => {
      const pkg = (config.android?.package || 'com.abinashbir.ExpenseTracker').replace(/\./g, '/');
      const targetDir = path.join(mod.modRequest.platformProjectRoot, 'app/src/main/java', pkg, 'sms');
      const sourceDir = path.join(mod.modRequest.projectRoot, 'plugins/android-sms');

      if (fs.existsSync(sourceDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
        for (const file of fs.readdirSync(sourceDir)) {
          if (file.endsWith('.kt')) {
            fs.copyFileSync(path.join(sourceDir, file), path.join(targetDir, file));
          }
        }
      }
      return mod;
    },
  ]);
}

module.exports = function withSmsTransactionTracking(config) {
  config = withSmsManifest(config);
  config = withSmsMainApplication(config);
  config = withSmsKotlinSources(config);
  return config;
};
