import 'reflect-metadata';
import 'dotenv/config';
import {NestFactory} from '@nestjs/core';
import {AppModule} from './app.module';
import {readAuthMode} from './auth-mode';
async function bootstrap(){
 const mode=readAuthMode(process.env);
 const app=await NestFactory.create(AppModule,{logger:['error','warn','log']});
 app.setGlobalPrefix('api/v1',{exclude:['health']});
 app.enableShutdownHooks();
 await app.listen(Number(process.env.PORT??3000),mode.kind==='jwt-preview'?'127.0.0.1':'0.0.0.0');
}
bootstrap().catch(()=>{console.error('api_startup_failed');process.exitCode=1;});
