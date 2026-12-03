import {Platform} from 'react-native';
import {AuthClientError,createAuthClient,createSessionManager} from './auth-client';
import {nativeCredentialStore} from './auth-secure-store';
import {authPreviewOrigin,nativeAuthConfig} from './auth-preview';
import {createNativeAccountCollection} from './account-collection';
type Runtime={client:ReturnType<typeof createAuthClient>;manager:ReturnType<typeof createSessionManager>;collection:ReturnType<typeof createNativeAccountCollection>};
/** Shared by home and share routes; no separate session manager or Demo fallback. */
export let runtime:Runtime|undefined;
export function getRuntime():Runtime{
 if(nativeAuthConfig.kind==='invalid'||nativeAuthConfig.kind==='demo')throw new AuthClientError('configuration');
 if(Platform.OS!=='ios'&&Platform.OS!=='android')throw new AuthClientError('configuration');
 if(!runtime){
  const client=createAuthClient(authPreviewOrigin);
  const manager=createSessionManager(client,nativeCredentialStore);
  runtime={client,manager,collection:createNativeAccountCollection(manager)};
 }
 return runtime;
}
