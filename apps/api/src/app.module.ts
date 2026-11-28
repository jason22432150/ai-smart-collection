import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { HealthController } from './health.controller';
import { BookmarksController } from './bookmarks.controller';
import { DemoGuard } from './demo.guard';
import { DbService } from './db.service';
@Module({
 controllers:[HealthController,BookmarksController],
 providers:[DbService,{provide:APP_GUARD,useClass:DemoGuard}],
})
export class AppModule {}
