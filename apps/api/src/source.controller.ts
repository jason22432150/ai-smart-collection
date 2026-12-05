import {BadRequestException,Body,Controller,Get,HttpCode,NotFoundException,Post,Query,Req,ServiceUnavailableException} from '@nestjs/common';
import {AuthHttpRoute} from './auth-http-policy';
import type {AuthRequest} from './auth-context';
import {SourceRuntime} from './source-runtime';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function uuid(value:unknown):string{
 if(typeof value!=='string'||!UUID.test(value))throw new BadRequestException('invalid source identifier');
 return value;
}
function fields(raw:unknown,required:string[],optional:string[]=[]):Record<string,unknown>{
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||!required.every(k=>Object.hasOwn(raw,k))||
  Object.keys(raw).some(k=>!required.includes(k)&&!optional.includes(k)))throw new BadRequestException('invalid source request');
 return raw as Record<string,unknown>;
}
@Controller('source')
export class SourceController{
 constructor(private readonly source:SourceRuntime){}
 private token(req:AuthRequest):string{
  if(!this.source.httpEnabled)throw new NotFoundException();
  return req.headers.authorization!.slice(7);
 }
 private async safe(fn:()=>Promise<unknown>){
  try{return await fn();}catch(e){
   const message=(e as Error)?.message;
   if(message==='source_queue_rejected'||message==='source_query_not_found')throw new NotFoundException();
   throw new ServiceUnavailableException();
  }
 }
 @Post('tasks')
 @HttpCode(202)
 @AuthHttpRoute('authenticated')
 async enqueue(@Req() req:AuthRequest,@Body() raw:unknown){
  const accessToken=this.token(req),b=fields(raw,['bookmarkId','requestId','operation','consent']);
  const bookmarkId=uuid(b.bookmarkId),requestId=uuid(b.requestId);
  if(!((b.operation==='INITIAL_CAPTURE'&&b.consent==='INITIAL_CAPTURE_PERMISSION')||(b.operation==='REFRESH_SOURCE'&&b.consent==='EXPLICIT_REFRESH_PERMISSION')))
   throw new BadRequestException('explicit matching capture consent required');
  return this.safe(()=>this.source.enqueueArticle({accessToken,bookmarkId,requestId,operation:b.operation,consent:b.consent}));
 }
 @Get('task')
 @AuthHttpRoute('authenticated')
 async task(@Req() req:AuthRequest,@Query() raw:unknown){
  const accessToken=this.token(req),q=fields(raw,['bookmarkId','jobId']),bookmarkId=uuid(q.bookmarkId),jobId=uuid(q.jobId);
  return this.safe(()=>this.source.task({accessToken,bookmarkId,jobId}));
 }
 @Get('snapshots')
 @AuthHttpRoute('authenticated')
 async snapshots(@Req() req:AuthRequest,@Query() raw:unknown){
  const accessToken=this.token(req),q=fields(raw,['bookmarkId'],['after','limit']),bookmarkId=uuid(q.bookmarkId);
  const after=q.after===undefined?null:uuid(q.after);
  if(q.limit!==undefined&&(typeof q.limit!=='string'||!/^(?:[1-9]|[1-4][0-9]|50)$/.test(q.limit)))throw new BadRequestException('limit must be 1..50');
  const limit=q.limit===undefined?20:Number(q.limit);
  return this.safe(()=>this.source.listSnapshots({accessToken,bookmarkId,after,limit}));
 }
 @Post('analysis-jobs')
 @HttpCode(202)
 @AuthHttpRoute('authenticated')
 async requestAi(@Req() req:AuthRequest,@Body() raw:unknown){
  const accessToken=this.token(req),b=fields(raw,['bookmarkId','snapshotId','requestId','provider','model','consent','resultConsent']);
  const bookmarkId=uuid(b.bookmarkId),snapshotId=uuid(b.snapshotId),requestId=uuid(b.requestId);
  if(b.provider!=='local-openai'||typeof b.model!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(b.model)||
   b.consent!=='EXPLICIT_AI_ANALYSIS_PERMISSION'||b.resultConsent!=='EXPLICIT_AI_RESULT_STORAGE_PERMISSION')
   throw new BadRequestException('explicit AI and result storage consent required');
  return this.safe(()=>this.source.requestAi({accessToken,bookmarkId,snapshotId,requestId,provider:b.provider,model:b.model,consent:b.consent,resultConsent:b.resultConsent}));
 }
 @Get('analysis-job')
 @AuthHttpRoute('authenticated')
 async aiJob(@Req() req:AuthRequest,@Query() raw:unknown){
  const accessToken=this.token(req),q=fields(raw,['bookmarkId','snapshotId','jobId']);
  const bookmarkId=uuid(q.bookmarkId),snapshotId=uuid(q.snapshotId),jobId=uuid(q.jobId);
  return this.safe(()=>this.source.aiJob({accessToken,bookmarkId,snapshotId,jobId}));
 }
 @Get('analyses')
 @AuthHttpRoute('authenticated')
 async analyses(@Req() req:AuthRequest,@Query() raw:unknown){
  const accessToken=this.token(req),q=fields(raw,['bookmarkId','snapshotId']),bookmarkId=uuid(q.bookmarkId),snapshotId=uuid(q.snapshotId);
  return this.safe(()=>this.source.readAnalyses({accessToken,bookmarkId,snapshotId}));
 }
 @Get('snapshot')
 @AuthHttpRoute('authenticated')
 async snapshot(@Req() req:AuthRequest,@Query() raw:unknown){
  const accessToken=this.token(req),q=fields(raw,['bookmarkId','snapshotId']),bookmarkId=uuid(q.bookmarkId),snapshotId=uuid(q.snapshotId);
  return this.safe(()=>this.source.readSnapshot({accessToken,bookmarkId,snapshotId}));
 }
}
