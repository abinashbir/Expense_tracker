import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MOCK_RN_URL = 'mock://react-native';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react-native') {
      return { url: MOCK_RN_URL, shortCircuit: true };
    }
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const candidate = path.resolve(parentDir, specifier);
      if (!fs.existsSync(candidate) && fs.existsSync(`${candidate}.js`)) {
        return { url: pathToFileURL(`${candidate}.js`).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === MOCK_RN_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const Platform = { OS: 'android' };
          export const NativeModules = {};
          export const PermissionsAndroid = {
            PERMISSIONS: { READ_SMS: 'android.permission.READ_SMS', RECEIVE_SMS: 'android.permission.RECEIVE_SMS' },
            RESULTS: { GRANTED: 'granted', DENIED: 'denied' },
            requestMultiple: async () => ({ 'android.permission.READ_SMS': 'denied', 'android.permission.RECEIVE_SMS': 'denied' }),
          };
          export class NativeEventEmitter {
            addListener() { return { remove() {} }; }
          }
        `,
      };
    }
    return nextLoad(url, context);
  },
});
