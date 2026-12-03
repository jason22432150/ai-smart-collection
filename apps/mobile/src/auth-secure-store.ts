import * as SecureStore from 'expo-secure-store';
import type {CredentialStore} from './auth-client';
import {nativeAuthConfig} from './auth-preview';
// Separate from legacy Demo token and SQLite. One device-local record.
const KEY=nativeAuthConfig.kind==='private'?'native-private-session-v1':'native-auth-session-v1';
const options={keychainAccessible:SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY};
export const nativeCredentialStore:CredentialStore={
 read:()=>SecureStore.getItemAsync(KEY,options),
 write:value=>SecureStore.setItemAsync(KEY,value,options),
 clear:()=>SecureStore.deleteItemAsync(KEY,options)
};
