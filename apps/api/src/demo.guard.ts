import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
@Injectable()
export class DemoGuard implements CanActivate {
 canActivate(context:ExecutionContext):boolean {
  const req=context.switchToHttp().getRequest<Request>();
  if(req.path==='/health')return true;
  const token=process.env.DEMO_BEARER_TOKEN??'';
  const header=req.headers.authorization??'';
  if(!header.startsWith('Bearer ')||!token)throw new UnauthorizedException();
  const supplied=Buffer.from(header.slice(7));const expected=Buffer.from(token);
  if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))throw new UnauthorizedException();
  return true;
 }
}
