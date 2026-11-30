// Build-time public setting, not a credential. Nonempty invalid value fails closed.
export const authPreviewOrigin=process.env.EXPO_PUBLIC_AUTH_PREVIEW_ORIGIN??'';
export const authPreviewEnabled=authPreviewOrigin.length>0;
