import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,copyFile,writeFile,mkdtemp,rm,readFile,chmod,symlink,stat} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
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
 assert.deepEqual(validateLaunchEnv(env),{configurationValid:true,bind:'127.0.0.1',emailDelivery:'smtp',googleConfigured:false,apiOrigin:'https://api.collection-demo.net',webOrigin:'https://collection.collection-demo.net'});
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

test('manual CLI creates only the requested configuration, with exclusive permissions and no real Docker calls',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'manual-deploy-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 for(const file of ['scripts/private-deploy.mjs','scripts/private-deployment-preflight.cjs','apps/api/src/auth-private-config.cjs','scripts/private-operator.sh']){
  await mkdir(join(dir,dirname(file)),{recursive:true});
  await copyFile(new URL('../'+file,import.meta.url),join(dir,file));
 }
 const cli=(...args)=>spawnSync(process.execPath,['scripts/private-deploy.mjs',...args],{cwd:dir,encoding:'utf8'});
 assert.match(cli('check','--manual').stderr,/invalid_command/);
 assert.match(cli('init','--allow-public').stderr,/invalid_command/);
 const result=cli('init','--manual');
 assert.equal(result.status,0);
 assert.deepEqual(JSON.parse(result.stdout),{created:true,configurationComplete:false});
 const file=join(dir,'.env.private');
 const initial=await readFile(file,'utf8');
 assert.equal((await stat(file)).mode&0o777,0o600);
 assert.doesNotMatch(initial,/AUTH_PRIVATE_SMTP_/);
 assert.match(cli('init').stderr,/configuration_already_exists/);
 assert.equal(await readFile(file,'utf8'),initial);
 await assert.rejects(readLaunchEnv(file),/placeholder_origin/);
 await writeFile(file,initial.replaceAll('example.com','collection-demo.net'));
 const summary=await readLaunchEnv(file);
 assert.equal(summary.emailDelivery,'manual');
 assert.equal(summary.bind,'127.0.0.1');
 assert.equal(summary.googleConfigured,false);
 assert.throws(()=>authorizeStart({...summary,bind:'0.0.0.0'}),/public_bind_requires/);
 if(process.platform==='win32')return;
 // A local stub must not receive shell overrides to the activation host, mode or Docker context.
 await writeFile(join(dir,'docker'),`#!/bin/sh
set -e
test "$1" = --host && test "$2" = unix:///var/run/docker.sock || exit 1
test -z "$PRIVATE_WEB_ORIGIN" 2>/dev/null || exit 1
test -z "$AUTH_PRIVATE_EMAIL_DELIVERY" 2>/dev/null || exit 1
test -z "$DOCKER_HOST" 2>/dev/null || exit 1
test "$PRIVATE_ENV_FILE" = "$PWD/.env.private"
`,{mode:0o700});
 const env={...process.env,PATH:dir+':'+process.env.PATH,PRIVATE_WEB_ORIGIN:'https://other.invalid',AUTH_PRIVATE_EMAIL_DELIVERY:'smtp',DOCKER_HOST:'tcp://remote:2375'};
 const checked=spawnSync(process.execPath,['scripts/private-deploy.mjs','check'],{cwd:dir,env,encoding:'utf8'});
 assert.equal(checked.status,0);
 assert.equal(JSON.parse(checked.stdout).emailDelivery,'manual');
 const operator=spawnSync('bash',['scripts/private-operator.sh','help'],{cwd:dir,env,encoding:'utf8'});
 assert.equal(operator.status,0);
});
