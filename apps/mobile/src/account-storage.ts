import * as SQLite from 'expo-sqlite';
import {getRandomBytesAsync} from 'expo-crypto';
import {accountScope,createAccountStore} from './account-store';
import {authOrigin,googleBinding} from './auth-client';
import type {SessionView} from './auth-client';
import {normalizeSharedUrl} from './share-utils';
import {nativeAuthConfig} from './auth-preview';

// Separate database from smart-collection.db. Do not eagerly open it in Demo mode.
let dbPromise:ReturnType<typeof SQLite.openDatabaseAsync>|undefined;
/** Only pass a server-confirmed SessionView from the session manager.
 * Caller must enforce current-session lifetime before exposing results or dispatching uploads.
 */
export async function openAccountStore(origin:string,session:SessionView){
 if(session.userId!==session.profile.userId)throw Error('invalid_account_scope');
 const scope=accountScope(authOrigin(origin),session.userId);
 dbPromise??=SQLite.openDatabaseAsync(nativeAuthConfig.kind==='private'?'smart-collection-private-accounts.db':'smart-collection-accounts.db');
 let db:Awaited<ReturnType<typeof SQLite.openDatabaseAsync>>;
 try{db=await dbPromise;}catch(e){dbPromise=undefined;throw e;}
 return createAccountStore(db,scope,normalizeSharedUrl,async()=>googleBinding(await getRandomBytesAsync(32)));
}
