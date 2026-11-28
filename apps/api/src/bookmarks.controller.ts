import { BadRequestException, Body, Controller, Get, Post, Query } from '@nestjs/common';
import { DbService } from './db.service';
const { normalizeUrl } = require('./url.cjs') as { normalizeUrl: (s: string) => string };
const DEMO_USER = '00000000-0000-4000-8000-000000000001';
interface CreateBookmarkBody { url?: unknown; intent?: unknown; clientRequestId?: unknown }
@Controller('bookmarks')
export class BookmarksController {
 constructor(private readonly db: DbService) {}
 @Get()
 async list(@Query('limit') rawLimit?: string) {
  const requested=Number(rawLimit??50);
  if(!Number.isInteger(requested)||requested<1||requested>100)throw new BadRequestException('limit must be 1..100');
  const result=await this.db.pool.query(
   'SELECT id, original_url AS "originalUrl", canonical_url AS "canonicalUrl", user_intent AS "intent", status, created_at AS "createdAt" FROM bookmarks WHERE owner_id=$1 ORDER BY created_at DESC LIMIT $2',[DEMO_USER,requested]);
  return {data:result.rows};
 }
 @Post()
 async create(@Body() body:CreateBookmarkBody) {
  if(typeof body?.url!=='string')throw new BadRequestException('url must be a string');
  if(body.intent!=null&&(typeof body.intent!=='string'||body.intent.length>500))throw new BadRequestException('intent must be <=500 chars');
  let canonical:string;
  try{canonical=normalizeUrl(body.url)}catch{throw new BadRequestException('invalid or unsupported URL')}
  const inserted=await this.db.pool.query(
   'INSERT INTO bookmarks (owner_id, original_url, canonical_url, user_intent) VALUES ($1,$2,$3,$4) ON CONFLICT (owner_id, canonical_url) DO NOTHING RETURNING id',
   [DEMO_USER,body.url,canonical,body.intent??null]);
  const row=await this.db.pool.query(
   'SELECT id, original_url AS "originalUrl", canonical_url AS "canonicalUrl", user_intent AS "intent", status, created_at AS "createdAt" FROM bookmarks WHERE owner_id=$1 AND canonical_url=$2',
   [DEMO_USER,canonical]);
  return {data:row.rows[0],alreadySaved:inserted.rowCount===0};
 }
}
