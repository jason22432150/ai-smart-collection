import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,chmod,symlink,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {generateTemplate,parsePrivateEnv,validateLaunchEnv,initFile,readLaunchEnv,dockerEnvironment,composeArgs,authorizeStart} from '../scripts/private-deploy.mjs';
function fixture(){
 return generateTemplate().replaceAll('example.com','collection-demo.net').replace('REPLACE_SMTP_USER','fixture-user').replace('REPLACE_SMTP_PASSWORD','fixture-password!%');
}
test('generated secrets differ and placeholders prevent launch',()=>{
 const a=parsePrivateEnv(generateTemplate()),b=parsePrivateEnv(generateTemplate());
 for(const k of ['PRIVATE_POSTGRES_PASSWORD','PRIVATE_API_DB_PASSWORD','PRIVATE_REDIS_PASSWORD','AUTH_PRIVATE_KEY_B64','AUTH_PRIVATE_RATE_SECRET_B64','AUTH_PRIVATE_MAIL_KEY_B64'])assert.notEqual(a[k],b[k]);
 assert.throws(()=>validateLaunchEnv(a));
 const env=parsePrivateEnv(fixture());
 assert.equal(env.AUTH_PRIVATE_SMTP_PASSWORD,'fixture-password!%');
 assert.notEqual(env.PRIVATE_POSTGRES_PASSWORD,env.PRIVATE_API_DB_PASSWORD);
 assert.throws(()=>validateLaunchEnv({...env,PRIVATE_API_DB_PASSWORD:env.PRIVATE_POSTGRES_PASSWORD}),/database_separation/);
 assert.deepEqual(validateLaunchEnv(env),{configurationValid:true,bind:'127.0.0.1',googleConfigured:false,apiOrigin:'https://api.collection-demo.net',webOrigin:'https://collection.collection-demo.net'});
});
test('dotenv rejects unknown overrides, duplicates and substitution',()=>{
 for(const line of ['AUTH_MODE=private','PRIVATE_GATEWAY_CADDYFILE=/tmp/evil','PRIVATE_ENV_FILE=/tmp/other','COMPOSE_FILE=evil','AUTH_PREVIEW_HTTP=true','AUTH_PRIVATE_SMTP_PASSWORD=x','UNEXPECTED=x','PRIVATE_GATEWAY_BIND=$BIND','export EXTRA=x']){
  assert.throws(()=>parsePrivateEnv(fixture()+line+'\n'),/invalid_env_line/);
 }
 assert.throws(()=>parsePrivateEnv(fixture().replace('fixture-password!%','$SECRET')),/invalid_env_line/);
 const env=parsePrivateEnv(fixture());
 assert.throws(()=>validateLaunchEnv({...env,PRIVATE_GATEWAY_BIND:'192.168.1.2'}),/invalid_gateway_bind/);
 assert.throws(()=>validateLaunchEnv({...env,PRIVATE_API_ORIGIN:'https://api.example.com'}),/placeholder_origin/);
 const publicConfig=validateLaunchEnv({...env,PRIVATE_GATEWAY_BIND:'0.0.0.0'});
 assert.throws(()=>authorizeStart(publicConfig),/public_bind_requires/);
 assert.doesNotThrow(()=>authorizeStart(publicConfig,'--allow-public'));
});
test('init is exclusive and private and does not overwrite symlinks',async t=>{
 const d=await mkdtemp(join(tmpdir(),'collection-deploy-'));t.after(()=>rm(d,{recursive:true,force:true}));
 const p=join(d,'private.env');
 await initFile(p);assert.equal((await stat(p)).mode&0o777,0o600);
 const before=await readFile(p,'utf8');await assert.rejects(initFile(p),{code:'EEXIST'});assert.equal(await readFile(p,'utf8'),before);
 const link=join(d,'link');await symlink(p,link);await assert.rejects(initFile(link),{code:'EEXIST'});await assert.rejects(readLaunchEnv(link),/unsafe_private_env_file/);
 await chmod(p,0o644);await assert.rejects(readLaunchEnv(p),/unsafe_private_env_file/);
});
test('fixed local socket, project and Compose files; shell overrides discarded',()=>{
 const env=dockerEnvironment({PATH:'/usr/bin',HOME:'/home/fixture',COMPOSE_FILE:'other',COMPOSE_PROJECT_NAME:'other',PRIVATE_GATEWAY_BIND:'0.0.0.0',PRIVATE_POSTGRES_PASSWORD:'bad',DOCKER_HOST:'tcp://other:2375',DOCKER_CONTEXT:'remote'},'/tmp/private.env');
 assert.deepEqual(env,{PATH:'/usr/bin',HOME:'/home/fixture',PRIVATE_ENV_FILE:'/tmp/private.env'});
 const args=composeArgs('start','/tmp/private.env');
 assert.deepEqual(args.slice(0,3),['--host','unix:///var/run/docker.sock','compose']);assert.ok(args.includes('ai-smart-collection-private'));
 assert.equal(args.filter(x=>x==='-f').length,3);assert.deepEqual(args.slice(-6),['up','-d','--build','--wait','--wait-timeout','180']);
 assert.deepEqual(composeArgs('stop').slice(-4),['stop','gateway','web','api']);
 for(const action of ['down','prune','exec','update'])assert.throws(()=>composeArgs(action),/invalid_command/);
});
