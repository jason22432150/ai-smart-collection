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
@Injectable()
export class SourceRuntime {
 private readonly service;
 constructor(db:DbService,private readonly auth:AuthRuntime){
  this.service=createSourceRuntime({
   pool:db.pool,
   accessTokens:{verifyDetailed:async token=>{
    if(this.auth.mode.kind!=='private'||this.auth.mode.config.databaseMode!=='runtime'||!this.auth.httpEnabled)
     throw Object.assign(Error('source_runtime_rejected'),{name:'InvalidAccessTokenError'});
    const verify=this.auth.verifier();
    if(!verify)throw Error('source_runtime_unavailable');
    return verify(token);
   }}
  });
 }
 private requirePrivateRuntime(){
  if(this.auth.mode.kind!=='private'||this.auth.mode.config.databaseMode!=='runtime'||!this.auth.httpEnabled)
   throw Error('source_runtime_unavailable');
 }
 async plan(input:unknown){
  this.requirePrivateRuntime();
  return this.service.plan(input);
 }
 async captureArticle(input:unknown){
  this.requirePrivateRuntime();
  // No production transient rights provider or egress boundary configured.
  // Deliberately no capture enable flag or runtime configuration override.
  return this.service.captureArticle(input);
 }
}
