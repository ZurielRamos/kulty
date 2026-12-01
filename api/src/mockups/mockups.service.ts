import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Mockup, MockupType } from './mockups.entity';
import { CloudinaryService } from '../cloudinary/cloudinary.service';

@Injectable()
export class MockupsService {
  constructor(
    @InjectRepository(Mockup)
    private readonly mockupRepo: Repository<Mockup>,
    private readonly cloudinary: CloudinaryService,
  ) {}

  findAll(): Promise<Mockup[]> {
    return this.mockupRepo.find({
      where: { isActive: true },
      order: { createdAt: 'DESC' },
    });
  }

  findByType(type: MockupType): Promise<Mockup[]> {
    return this.mockupRepo.find({
      where: { type, isActive: true },
    });
  }

  async create(data: {
    title: string;
    type: MockupType;
    mockupUuid: string;
    smartObjectUuid: string;
    previewUrl?: string;
  }): Promise<Mockup> {
    const mockup = this.mockupRepo.create(data);
    return this.mockupRepo.save(mockup);
  }

  async remove(id: number): Promise<void> {
    await this.mockupRepo.update(id, { isActive: false });
  }

  async update(id: number, data: Partial<{
    title: string;
    type: MockupType;
    mockupUuid: string;
    smartObjectUuid: string;
    previewUrl: string;
  }>): Promise<Mockup> {
    await this.mockupRepo.update(id, data);
    return this.mockupRepo.findOneBy({ id }) as Promise<Mockup>;
  }

  async uploadPreview(id: number, buffer: Buffer): Promise<Mockup> {
    const url = await this.cloudinary.uploadBuffer(buffer, 'previews');
    await this.mockupRepo.update(id, { previewUrl: url });
    return this.mockupRepo.findOneBy({ id }) as Promise<Mockup>;
  }
}
