#!/usr/bin/env node
// SELFHOST-ANDROID-01: build only. Never load signing keys, install, or deploy.
import {spawnSync} from 'node:child_process';
import {appendFileSync, existsSync, readdirSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {assertFreshNativeDirectory, buildEnvironment, PRIVATE_ID} from '../../../scripts/private-mobile-build.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const android = join(root, 'apps/mobile/android');
const prepare = join(root, 'scripts/private-mobile-build.mjs');

export function options(args, parent) {
  const [origin, version, google = 'false'] = args;
  if (args.length > 3 || !/^[1-9]\d{0,9}$/.test(version ?? '') || Number(version) > 2100000000)
    throw Error('usage: selfhost-android.mjs HTTPS_ORIGIN VERSION_CODE [true|false]');
  const env = buildEnvironment(parent, origin, google);
  return {origin, version, google, env: {...env, NODE_ENV: 'production', CI: '1'}};
}

export function verifyArtifact(badging, bundle, {origin, version}) {
  const header = badging.split('\n').find(s => s.startsWith('package: ')) ?? '';
  if (!header.includes("name='" + PRIVATE_ID + "'") || !header.includes("versionCode='" + version + "'") ||
      badging.includes('application-debuggable')) throw Error('unexpected_android_identity');
  for (const marker of [origin, 'native-private-session-v1', 'smart-collection-private-accounts.db'])
    if (!bundle.includes(marker)) throw Error('private_bundle_marker_missing');
}

async function build() {
  const config = options(process.argv.slice(2), process.env);
  const {origin, version, google, env} = config;
  await assertFreshNativeDirectory(android);
  const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT;
  if (!sdk) throw Error('ANDROID_HOME required');
  const tools = join(sdk, 'build-tools');
  const aapt = readdirSync(tools).filter(v => /^\d+\.\d+\.\d+$/.test(v))
    .sort((a,b) => b.localeCompare(a, 'en', {numeric:true}))
    .map(v => join(tools, v, 'aapt')).find(p => existsSync(p));
  if (!aapt) throw Error('Android SDK build-tools aapt required');

  function run(command, args, capture=false) {
    const result = spawnSync(command, args, {cwd:root, env, stdio:capture?'pipe':'inherit', maxBuffer:128*1024*1024});
    if (result.error || result.status !== 0) throw Error('failed: ' + command);
    return result.stdout;
  }
  run('unzip', ['-v'], true);
  run(process.execPath, ['--experimental-strip-types', prepare, 'export-check', 'android', origin, google]);
  run(process.execPath, ['--experimental-strip-types', prepare, 'prepare', 'android', origin, google]);
  // Only this newly generated CNG tree. Disable Expo's debug signing for release.
  appendFileSync(join(android, 'app/build.gradle'),
    '\nandroid {\n  defaultConfig { versionCode ' + version + ' }\n  buildTypes { release { signingConfig = null } }\n}\n');
  run(join(android, 'gradlew'), ['-p',android,':app:assembleRelease','--no-daemon','--no-build-cache','--console=plain']);
  const apk = join(android,'app/build/outputs/apk/release/app-release-unsigned.apk');
  verifyArtifact(run(aapt,['dump','badging',apk],true).toString(),
    run('unzip',['-p',apk,'assets/index.android.bundle'],true),config);
  console.log(JSON.stringify({apk, origin, version, signed:false, installed:false}));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  build().catch(e => { console.error(e.message); process.exitCode=1; });
