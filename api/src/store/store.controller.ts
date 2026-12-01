import {
  Controller,
  Get,
  Put,
  Body,
} from '@nestjs/common';
import { StoreService } from './store.service';

@Controller('store')
export class StoreController {
  constructor(private readonly storeService: StoreService) {}

  @Get()
  get() {
    return this.storeService.get();
  }

  @Put()
  update(
    @Body()
    body: {
      phone?: string;
      instagram?: string;
      facebook?: string;
      tiktok?: string;
      prices?: { size: string; price: number }[];
    },
  ) {
    return this.storeService.update(body);
  }
}
