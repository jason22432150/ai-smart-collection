import 'reflect-metadata';
import 'dotenv/config';
import {NestFactory} from '@nestjs/core';
import {AppModule} from './app.module';
import {readAuthMode} from './auth-mode';
const {gatewayMiddleware}=require('./auth-private-gateway.cjs');
async function bootstrap(){
 const mode=readAuthMode(process.env);
 const app=await NestFactory.create(AppModule,{logger:['error','warn','log']});
 const behindGateway=mode.kind==='private'&&mode.config.gatewayEnabled;
 if(mode.kind==='private'&&behindGateway)app.use(gatewayMiddleware.withWeb(mode.config.webEnabled));
 app.setGlobalPrefix('api/v1',{exclude:['health']});
 app.enableShutdownHooks();
 await app.listen(Number(process.env.PORT??3000),mode.kind==='demo'||behindGateway?'0.0.0.0':'127.0.0.1');
}
bootstrap().catch(()=>{console.error('api_startup_failed');process.exitCode=1;});
