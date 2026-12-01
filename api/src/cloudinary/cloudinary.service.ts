import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { SettingsService } from '../settings/settings.service';

export type CloudinaryFolder = 'arts' | 'mockups' | 'previews';

const ROOT_FOLDER = 'arteka';

@Injectable()
export class CloudinaryService {
  private readonly logger = new Logger(CloudinaryService.name);

  constructor(private readonly settings: SettingsService) {}

  uploadBuffer(buffer: Buffer, folder: CloudinaryFolder): Promise<string> {
    const dataUri = `data:image/jpeg;base64,${buffer.toString('base64')}`;
    return this.upload(dataUri, folder);
  }

  /** Sube un data URI o una URL remota y devuelve la secure_url. */
  async upload(file: string, folder: CloudinaryFolder): Promise<string> {
    const cloudName = this.settings.get('CLOUDINARY_CLOUD_NAME');
    const apiKey = this.settings.get('CLOUDINARY_API_KEY');
    const apiSecret = this.settings.get('CLOUDINARY_API_SECRET');

    if (!cloudName || !apiKey || !apiSecret) {
      throw new Error(
        'Cloudinary no está configurado (CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET)',
      );
    }

    const timestamp = Math.floor(Date.now() / 1000);
    const fullFolder = `${ROOT_FOLDER}/${folder}`;
    // Firma: parámetros ordenados alfabéticamente (sin file ni api_key) + secret
    const signature = createHash('sha1')
      .update(`folder=${fullFolder}&timestamp=${timestamp}${apiSecret}`)
      .digest('hex');

    const response = await fetch(
      `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          file,
          api_key: apiKey,
          timestamp,
          folder: fullFolder,
          signature,
        }),
      },
    );

    if (!response.ok) {
      const error = await response.json().catch(() => null);
      this.logger.error(`Cloudinary error: ${JSON.stringify(error)}`);
      throw new Error(
        `Error al subir a Cloudinary: ${error?.error?.message || response.statusText}`,
      );
    }

    const data = await response.json();
    return data.secure_url;
  }
}
