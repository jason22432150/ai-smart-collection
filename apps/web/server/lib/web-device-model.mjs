import {WebAuthError} from './web-auth-policy.mjs';
export const DEVICE_PAGE_SIZE=20;
export const validFamilyId=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const date=v=>typeof v==='string'&&Number.isFinite(Date.parse(v));
export function devicePage(value,after,currentFamily){
 if(!Array.isArray(value?.items)||value.items.length>DEVICE_PAGE_SIZE||!validFamilyId(currentFamily))throw new WebAuthError(503);
 const items=[];let previous=after;
 for(const v of value.items){
  if(!v||!validFamilyId(v.familyId)||(previous!==null&&v.familyId<=previous)||typeof v.current!=='boolean'||v.current!==(v.familyId===currentFamily)||(v.deviceLabel!==null&&(typeof v.deviceLabel!=='string'||v.deviceLabel.length>120))||!date(v.createdAt)||!date(v.lastRefreshAt)||!date(v.expiresAt))throw new WebAuthError(503);
  items.push({familyId:v.familyId,deviceLabel:v.deviceLabel,createdAt:new Date(v.createdAt).toISOString(),lastRefreshAt:new Date(v.lastRefreshAt).toISOString(),expiresAt:new Date(v.expiresAt).toISOString(),current:v.current});
  previous=v.familyId;
 }
 if(value.nextCursor!==null&&(!validFamilyId(value.nextCursor)||items.length!==DEVICE_PAGE_SIZE||value.nextCursor!==previous))throw new WebAuthError(503);
 return {items,nextCursor:value.nextCursor};
}
export function validatePasswordChange({currentPassword,newPassword}){
 const valid=v=>typeof v==='string'&&v.length>0&&v.length<=512&&!v.includes('\0');
 if(!valid(currentPassword)||!valid(newPassword)||currentPassword===newPassword)throw new WebAuthError(400);
 return {currentPassword,newPassword};
}
