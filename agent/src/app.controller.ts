import { Controller, Get } from '@nestjs/common';
import { AppService } from './app.service.js';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  /** Liveness probe for the ALB health check (design Decision 5). */
  @Get('health')
  getHealth(): { status: string } {
    return { status: 'ok' };
  }
}
