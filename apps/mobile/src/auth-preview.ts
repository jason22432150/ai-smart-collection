import {nativeAuthConfiguration} from './auth-build-config';
// Expo statically inlines these exact public property accesses. Never place secrets here.
export const nativeAuthConfig=nativeAuthConfiguration({
 mode:process.env.EXPO_PUBLIC_AUTH_MODE,
 privateOrigin:process.env.EXPO_PUBLIC_PRIVATE_API_ORIGIN,
 previewOrigin:process.env.EXPO_PUBLIC_AUTH_PREVIEW_ORIGIN,
 google:process.env.EXPO_PUBLIC_PRIVATE_GOOGLE
});
// Keep compatibility with existing home/share route gates: invalid is NOT Demo.
export const authPreviewEnabled=nativeAuthConfig.kind!=='demo';
export const authPreviewOrigin=nativeAuthConfig.origin;
