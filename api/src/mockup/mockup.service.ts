import { Injectable, Logger } from '@nestjs/common';
import { SettingsService } from '../settings/settings.service';
import { CloudinaryService } from '../cloudinary/cloudinary.service';

interface MockupTemplate {
  mockupUuid: string;
  smartObjectUuid: string;
}

@Injectable()
export class MockupService {
  private readonly logger = new Logger(MockupService.name);

  constructor(
    private readonly settings: SettingsService,
    private readonly cloudinary: CloudinaryService,
  ) {}

  async generateMockup(
    artImageUrl: string,
    template: MockupTemplate,
  ): Promise<string> {
    // 1. Generar mockup en Sudomock
    const response = await fetch('https://api.sudomock.com/api/v1/renders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.settings.get('SUDOMOCK_API_KEY'),
      },
      body: JSON.stringify({
        mockup_uuid: template.mockupUuid,
        smart_objects: [
          {
            uuid: template.smartObjectUuid,
            asset: {
              url: artImageUrl,
              fit: 'cover',
            },
          },
        ],
        export_options: {
          image_format: 'webp',
          image_size: 1080,
          quality: 90,
        },
      }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => null);
      this.logger.error(`Sudomock error: ${JSON.stringify(error)}`);
      throw new Error(
        `Error al generar mockup: ${error?.detail || response.statusText}`,
      );
    }

    const data = await response.json();
    const sudomockUrl = data.data.print_files[0].export_path;

    // 2. Subir a Cloudinary para almacenamiento permanente
    return this.cloudinary.upload(sudomockUrl, 'mockups');
  }
}
