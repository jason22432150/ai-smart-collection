import { BadRequestException, Body, ConflictException, Controller, Get, Post, Query } from '@nestjs/common';
import { DbService } from './db.service';
const { normalizeUrl } = require('./url.cjs') as { normalizeUrl: (s: string) => string };
const DEMO_USER = '00000000-0000-4000-8000-000000000001';
interface CreateBookmarkBody { url?: unknown; intent?: unknown; clientRequestId?: unknown }
const bookmarkColumns = 'id, original_url AS "originalUrl", canonical_url AS "canonicalUrl", user_intent AS "intent", status, created_at AS "createdAt"';

@Controller('bookmarks')
export class BookmarksController {
 constructor(private readonly db: DbService) {}
 @Get()
 async list(@Query('limit') rawLimit?: string) {
  const requested=Number(rawLimit??50);
  if(!Number.isInteger(requested)||requested<1||requested>100)throw new BadRequestException('limit must be 1..100');
  const result=await this.db.pool.query(
   'SELECT '+bookmarkColumns+' FROM bookmarks WHERE owner_id=$1 ORDER BY created_at DESC LIMIT $2',[DEMO_USER,requested]);
  return {data:result.rows};
 }
 @Post()
 async create(@Body() body:CreateBookmarkBody) {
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

  const client=await this.db.pool.connect();
  try {
   await client.query('BEGIN');
   if(requestId!==null) {
    // Serialize retries for the same owner and request ID. The primary key
    // below is the durable correctness guarantee; collisions only serialize.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text), hashtext($2::text))',[DEMO_USER,requestId]);
    const previous=await client.query(
     'SELECT canonical_url, bookmark_id FROM bookmark_ingest_requests WHERE owner_id=$1 AND client_request_id=$2',
     [DEMO_USER,requestId]
    );
    if(previous.rowCount) {
     if(previous.rows[0].canonical_url!==canonical)throw new ConflictException('clientRequestId already used for a different URL');
     const same=await client.query(
      'SELECT '+bookmarkColumns+' FROM bookmarks WHERE owner_id=$1 AND id=$2',
      [DEMO_USER,previous.rows[0].bookmark_id]
     );
     await client.query('COMMIT');
     return {data:same.rows[0],alreadySaved:true};
    }
   }
   const inserted=await client.query(
    'INSERT INTO bookmarks (owner_id, original_url, canonical_url, user_intent) VALUES ($1,$2,$3,$4) ON CONFLICT (owner_id, canonical_url) DO NOTHING RETURNING id',
    [DEMO_USER,body.url,canonical,body.intent??null]
   );
   const row=await client.query(
    'SELECT '+bookmarkColumns+' FROM bookmarks WHERE owner_id=$1 AND canonical_url=$2',
    [DEMO_USER,canonical]
   );
   if(requestId!==null) {
    await client.query(
     'INSERT INTO bookmark_ingest_requests (owner_id,client_request_id,canonical_url,bookmark_id) VALUES ($1,$2,$3,$4)',
     [DEMO_USER,requestId,canonical,row.rows[0].id]
    );
   }
   await client.query('COMMIT');
   return {data:row.rows[0],alreadySaved:inserted.rowCount===0};
  } catch(error) {
   await client.query('ROLLBACK');
   throw error;
  } finally {
   client.release();
  }
 }
}
