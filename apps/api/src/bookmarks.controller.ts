import { BadRequestException, Body, ConflictException, Controller, Get, Post, Query, Req } from '@nestjs/common';
import { AuthContext } from './auth-context';
import type { AuthRequest } from './auth-context';
const { normalizeUrl } = require('./url.cjs') as { normalizeUrl: (s: string) => string };
interface CreateBookmarkBody { url?: unknown; intent?: unknown; clientRequestId?: unknown }
const bookmarkColumns = 'id, original_url AS "originalUrl", canonical_url AS "canonicalUrl", user_intent AS "intent", status, created_at AS "createdAt"';

@Controller('bookmarks')
export class BookmarksController {
 constructor(private readonly auth: AuthContext) {}
 @Get()
 async list(@Req() req:AuthRequest,@Query('limit') rawLimit?: string,@Query('after') after?:string) {
  const requested=Number(rawLimit??50);
  if((rawLimit!==undefined&&typeof rawLimit!=='string')||!Number.isInteger(requested)||requested<1||requested>100)throw new BadRequestException('limit must be 1..100');
  if(after!==undefined&&(typeof after!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(after)))throw new BadRequestException('invalid cursor');
  return this.auth.withOwner(req,async(client,owner)=>{
   if(after!==undefined){
    const anchor=await client.query('SELECT id FROM bookmarks WHERE owner_id=$1 AND id=$2',[owner,after]);
    if(anchor.rowCount!==1)throw new BadRequestException('invalid cursor');
   }
   // Compare the exact database timestamp, not its millisecond JS serialization.
   const result=await client.query('SELECT '+bookmarkColumns+' FROM bookmarks WHERE owner_id=$1'+(after===undefined?'':' AND (created_at,id)<(SELECT created_at,id FROM bookmarks WHERE owner_id=$1 AND id=$3)')+' ORDER BY created_at DESC,id DESC LIMIT $2',after===undefined?[owner,requested+1]:[owner,requested+1,after]);
   const data=result.rows.slice(0,requested);
   return {data,nextCursor:result.rows.length>requested?data[data.length-1].id:null};
  });
 }
 @Post()
 async create(@Req() req:AuthRequest,@Body() body:CreateBookmarkBody) {
  if(body&&Object.keys(body).some(k=>!['url','intent','clientRequestId'].includes(k)))throw new BadRequestException('unsupported field');
  if(typeof body?.url!=='string')throw new BadRequestException('url must be a string');
  if(body.intent!=null&&(typeof body.intent!=='string'||body.intent.length>500))throw new BadRequestException('intent must be <=500 chars');
  let requestId: string|null=null;
  if(body.clientRequestId!=null){
   if(typeof body.clientRequestId!=='string'||body.clientRequestId.length>128||!body.clientRequestId.trim()){
    throw new BadRequestException('clientRequestId must be a nonempty string <=128 chars');
   }
   requestId=body.clientRequestId;
  }
  let canonical:string;
  try{canonical=normalizeUrl(body.url)}catch{throw new BadRequestException('invalid or unsupported URL')}

  return this.auth.withOwner(req,async(client,owner)=>{
   if(requestId!==null) {
    // Serialize retries for the same owner and request ID. The primary key
    // below is the durable correctness guarantee; collisions only serialize.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text), hashtext($2::text))',[owner,requestId]);
    const previous=await client.query(
     'SELECT canonical_url, bookmark_id FROM bookmark_ingest_requests WHERE owner_id=$1 AND client_request_id=$2',
     [owner,requestId]
    );
    if(previous.rowCount) {
     if(previous.rows[0].canonical_url!==canonical)throw new ConflictException('clientRequestId already used for a different URL');
     const same=await client.query(
      'SELECT '+bookmarkColumns+' FROM bookmarks WHERE owner_id=$1 AND id=$2',
      [owner,previous.rows[0].bookmark_id]
     );
     return {data:same.rows[0],alreadySaved:true};
    }
   }
   const inserted=await client.query(
    'INSERT INTO bookmarks (owner_id, original_url, canonical_url, user_intent) VALUES ($1,$2,$3,$4) ON CONFLICT (owner_id, canonical_url) DO NOTHING RETURNING id',
    [owner,body.url,canonical,body.intent??null]
   );
   const row=await client.query(
    'SELECT '+bookmarkColumns+' FROM bookmarks WHERE owner_id=$1 AND canonical_url=$2',
    [owner,canonical]
   );
   if(requestId!==null) {
    await client.query(
     'INSERT INTO bookmark_ingest_requests (owner_id,client_request_id,canonical_url,bookmark_id) VALUES ($1,$2,$3,$4)',
     [owner,requestId,canonical,row.rows[0].id]
    );
   }
   return {data:row.rows[0],alreadySaved:inserted.rowCount===0};
  });
 }
}
