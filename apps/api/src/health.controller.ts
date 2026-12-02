import { Controller, Get } from '@nestjs/common';
@Controller('health')
export class HealthController {
 @Get() getHealth(){return {status:'ok',service:'smart-collection-api',mode:process.env.AUTH_MODE==='private'?'private':process.env.AUTH_MODE==='jwt-preview'?'jwt-preview':'demo-only'};}
}
