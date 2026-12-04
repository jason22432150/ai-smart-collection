import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { HealthController } from './health.controller';
import { BookmarksController } from './bookmarks.controller';
import { AuthContext } from './auth-context';
import { AuthRuntime } from './auth-runtime';
import { AuthController, MeController } from './auth.controller';
import { DbService } from './db.service';
import { SourceController } from './source.controller';
import { SourceRuntime } from './source-runtime';
@Module({
 controllers:[HealthController,BookmarksController,AuthController,MeController,SourceController],
 providers:[DbService,AuthRuntime,SourceRuntime,AuthContext,{provide:APP_GUARD,useExisting:AuthContext}],
})
export class AppModule {}
