import 'reflect-metadata';
import 'dotenv/config';
import {NestFactory} from '@nestjs/core';
import {AppModule} from './app.module';
import {readAuthMode} from './auth-mode';
import {Pool} from 'pg';
const {assertRuntimeDatabase}=require('./auth-runtime-db.cjs');
const {gatewayMiddleware}=require('./auth-private-gateway.cjs');
async function bootstrap(){
 const mode=readAuthMode(process.env);
 if(mode.kind==='private'&&mode.config.databaseMode==='runtime'){
  const probe=new Pool({connectionString:process.env.DATABASE_URL,max:1,connectionTimeoutMillis:3000,statement_timeout:5000});
  try{await assertRuntimeDatabase(probe);}finally{await probe.end();}
 }
 const app=await NestFactory.create(AppModule,{logger:['error','warn','log']});
 const behindGateway=mode.kind==='private'&&mode.config.gatewayEnabled;
 if(mode.kind==='private'&&behindGateway)app.use(gatewayMiddleware.withWeb(mode.config.webEnabled));
 app.setGlobalPrefix('api/v1',{exclude:['health']});
 app.enableShutdownHooks();
 await app.listen(Number(process.env.PORT??3000),mode.kind==='demo'||behindGateway?'0.0.0.0':'127.0.0.1');
}
bootstrap().catch(()=>{console.error('api_startup_failed');process.exitCode=1;});
