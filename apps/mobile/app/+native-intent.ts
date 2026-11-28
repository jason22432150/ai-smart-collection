/** Expo Sharing deep-link handoff. Feature is experimental and requires real-device PoC. */
export async function redirectSystemPath({ path }: { path: string; initial: boolean }) {
 try {
  if(new URL(path).hostname==='expo-sharing')return '/handle-share';
  return path;
 } catch { return '/'; }
}
