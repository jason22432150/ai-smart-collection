import { Injectable } from '@nestjs/common';
import { AuthRuntime } from './auth-runtime';
import { DbService } from './db.service';
const {createSourceRuntime}=require('./source-runtime.cjs') as {
 createSourceRuntime:(options:{
  pool:DbService['pool'];
  accessTokens:{verifyDetailed:(token:string)=>Promise<{userId:string;sessionId:string;expiresAt:number}>};
 })=>{
  plan:(input:unknown)=>Promise<unknown>;
  captureArticle:(input:unknown)=>Promise<unknown>;
 };
};
const {createSourceCaptureQueue}=require('./source-capture-queue.cjs') as {
 createSourceCaptureQueue:(options:{pool:DbService['pool'];accessTokens:{verifyDetailed:(token:string)=>Promise<{userId:string;sessionId:string;expiresAt:number}>}})=>{enqueue:(input:unknown)=>Promise<unknown>};
};
const {createSourceQueries}=require('./source-private-queries.cjs') as {createSourceQueries:(options:{pool:DbService['pool'];accessTokens:{verifyDetailed:(token:string)=>Promise<{userId:string;sessionId:string;expiresAt:number}>}})=>{task:(input:unknown)=>Promise<unknown>;list:(input:unknown)=>Promise<unknown>;read:(input:unknown)=>Promise<unknown>;analysis:(input:unknown)=>Promise<unknown>;requestAi:(input:unknown)=>Promise<unknown>;aiJob:(input:unknown)=>Promise<unknown>}};
@Injectable()
export class SourceRuntime {
 private readonly service;
 private readonly queue;
 private readonly queries;
 constructor(db:DbService,private readonly auth:AuthRuntime){
  const accessTokens={verifyDetailed:async (token:string)=>{
    if(this.auth.mode.kind!=='private'||this.auth.mode.config.databaseMode!=='runtime'||!this.auth.httpEnabled)
     throw Object.assign(Error('source_runtime_rejected'),{name:'InvalidAccessTokenError'});
    const verify=this.auth.verifier();
    if(!verify)throw Error('source_runtime_unavailable');
    return verify(token);
   }};
  this.service=createSourceRuntime({pool:db.pool,accessTokens});
  this.queue=createSourceCaptureQueue({pool:db.pool,accessTokens});
  this.queries=createSourceQueries({pool:db.pool,accessTokens});
 }
 private requirePrivateRuntime(){
  if(this.auth.mode.kind!=='private'||this.auth.mode.config.databaseMode!=='runtime'||!this.auth.httpEnabled)
   throw Error('source_runtime_unavailable');
 }
 async plan(input:unknown){
  this.requirePrivateRuntime();
  return this.service.plan(input);
 }
 async enqueueArticle(input:unknown){
  this.requirePrivateRuntime();
  return this.queue.enqueue(input);
 }
 get httpEnabled(){return this.auth.mode.kind==='private'&&this.auth.mode.config.databaseMode==='runtime'&&this.auth.httpEnabled;}
 async task(input:unknown){this.requirePrivateRuntime();return this.queries.task(input);}
 async listSnapshots(input:unknown){this.requirePrivateRuntime();return this.queries.list(input);}
 async readSnapshot(input:unknown){this.requirePrivateRuntime();return this.queries.read(input);}
 async requestAi(input:unknown){this.requirePrivateRuntime();return this.queries.requestAi(input);}
 async aiJob(input:unknown){this.requirePrivateRuntime();return this.queries.aiJob(input);}
 async readAnalyses(input:unknown){this.requirePrivateRuntime();return this.queries.analysis(input);}
 async captureArticle(input:unknown){
  this.requirePrivateRuntime();
  // No production transient rights provider or egress boundary configured.
  // Deliberately no capture enable flag or runtime configuration override.
  return this.service.captureArticle(input);
 }
}
