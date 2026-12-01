import type {createSessionManager} from './auth-client';
import {createAccountCollection} from './account-sync';
import {openAccountStore} from './account-storage';
/** Instantiate once with the same manager used by login and logout. */
export function createNativeAccountCollection(manager:ReturnType<typeof createSessionManager>){
 return createAccountCollection(manager,openAccountStore);
}
