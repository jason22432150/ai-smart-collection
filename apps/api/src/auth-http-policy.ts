import {SetMetadata} from '@nestjs/common';
export const AUTH_HTTP_ROUTE='private-auth-http-route';
export const AuthHttpRoute=(access:'anonymous'|'authenticated'|'invitation'|'recovery'|'google'|'google-callback')=>SetMetadata(AUTH_HTTP_ROUTE,access);
