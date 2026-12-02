import type {AccountSessionKey,SessionView} from './auth-client';
import type {IncomingShareItem} from './share-utils.ts';
import {extractSharedWebUrls} from './share-utils.ts';
import {sameAccountSession} from './account-view.ts';
export const MAX_SHARE_URLS=20;
export type ShareReview=Readonly<{session:SessionView;payloadKey:string;urls:readonly string[]}>;
export function prepareShare(items:readonly IncomingShareItem[]){
 const urls=extractSharedWebUrls(items);
 // Include order and actual supported values; do not log/persist the fingerprint.
 const payloadKey=JSON.stringify(items.map(x=>[x.shareType??null,x.value??null]));
 return Object.freeze({payloadKey,urls:Object.freeze(urls),supported:urls.length>0&&urls.length<=MAX_SHARE_URLS});
}
export function reviewShare(payload:ReturnType<typeof prepareShare>,session:SessionView|null):ShareReview|null{
 if(!payload.supported||!session)return null;
 return Object.freeze({session,payloadKey:payload.payloadKey,urls:payload.urls});
}
export function shareReviewMatches(review:ShareReview|null,payloadKey:string,current:AccountSessionKey|null):review is ShareReview{
 return !!review&&review.payloadKey===payloadKey&&sameAccountSession(review.session,current);
}
/** Explicit reviewed target only; no automatic restoration, network sync or Demo path. */
export async function saveReviewedShare(review:ShareReview,payloadKey:string,current:AccountSessionKey|null,queueMany:(expected:AccountSessionKey,urls:readonly string[])=>Promise<void>){
 if(!shareReviewMatches(review,payloadKey,current)||review.urls.length<1||review.urls.length>MAX_SHARE_URLS)throw Error('stale_share_review');
 await queueMany(review.session,review.urls);
}
