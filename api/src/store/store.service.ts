import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StoreConfig } from './store.entity';

@Injectable()
export class StoreService {
  constructor(
    @InjectRepository(StoreConfig)
    private readonly storeRepo: Repository<StoreConfig>,
  ) {}

  async get(): Promise<StoreConfig> {
    let config = await this.storeRepo.findOne({ where: { id: 'main' } });
    if (!config) {
      config = this.storeRepo.create({ id: 'main' });
      await this.storeRepo.save(config);
    }
    return config;
  }

  async update(data: Partial<{
    phone: string;
    instagram: string;
    facebook: string;
    tiktok: string;
    prices: { size: string; price: number }[];
  }>): Promise<StoreConfig> {
    await this.storeRepo.upsert({ id: 'main', ...data }, ['id']);
    return this.get();
  }
}
