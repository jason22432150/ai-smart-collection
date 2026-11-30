import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { HealthController } from './health.controller';
import { BookmarksController } from './bookmarks.controller';
import { AuthContext } from './auth-context';
import { DbService } from './db.service';
@Module({
 controllers:[HealthController,BookmarksController],
 providers:[DbService,AuthContext,{provide:APP_GUARD,useExisting:AuthContext}],
})
export class AppModule {}
