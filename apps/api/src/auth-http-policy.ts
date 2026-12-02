import {SetMetadata} from '@nestjs/common';
export const AUTH_HTTP_ROUTE='private-auth-http-route';
export const AuthHttpRoute=(access:'anonymous'|'authenticated'|'invitation'|'recovery'|'google'|'web-google'|'web-unlink'|'web-google-link'|'web-email-link'|'google-callback'|'google-link'|'google-link-callback'|'email-link'|'email-link-callback'|'unlink'|'unlink-callback')=>SetMetadata(AUTH_HTTP_ROUTE,access);
