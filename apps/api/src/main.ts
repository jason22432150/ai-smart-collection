import 'reflect-metadata';
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
const { assertDemoMode } = require('./demo-policy.cjs') as { assertDemoMode: (env: NodeJS.ProcessEnv) => void };
async function bootstrap() {
 assertDemoMode(process.env);
 const token=process.env.DEMO_BEARER_TOKEN;
 if(!token||token.length<20||token.startsWith('REPLACE_'))throw new Error('DEMO_BEARER_TOKEN must be a strong local secret >=20 chars.');
 const app=await NestFactory.create(AppModule,{logger:['error','warn','log']});
 app.setGlobalPrefix('api/v1',{exclude:['health']});
 await app.listen(Number(process.env.PORT??3000),'0.0.0.0');
}
bootstrap().catch(e=>{console.error(e);process.exitCode=1;});
