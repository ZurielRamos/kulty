import { Body, Controller, Get, HttpCode, Post, Query, BadRequestException } from '@nestjs/common';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { InsightsService } from './insights.service';
import { SearchService } from '../products/search.service';
import { PRODUCT_EVENT_TYPES, type ProductEventType } from './product-event.entity';
import type { SearchSource } from './search-query.entity';

class ProductEventDto {
  @IsInt()
  @Min(1)
  productId: number;

  @IsIn(PRODUCT_EVENT_TYPES as unknown as string[])
  type: ProductEventType;

  @IsUUID()
  visitorId: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  query?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SOURCES: SearchSource[] = ['text', 'voice', 'chip'];

/** Entero acotado a partir de un query param. */
function intParam(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = parseInt(value ?? '', 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** Búsqueda de la tienda: GET /api/search */
@Controller('search')
export class SearchController {
  constructor(
    private readonly searchService: SearchService,
    private readonly insights: InsightsService,
  ) {}

  @Get()
  async search(
    @Query('q') q?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('visitorId') visitorId?: string,
    @Query('source') source?: string,
  ) {
    const query = (q ?? '').trim().slice(0, 200);
    if (!query) throw new BadRequestException('Falta el parámetro q');
    const lim = intParam(limit, 20, 1, 50);
    const off = intParam(offset, 0, 0, 1000);

    const { data, total, outcome } = await this.searchService.search(query, lim, off);

    // Sugerencias cuando no hay nada relevante: lo que está en tendencia
    const suggestions = total === 0 && off === 0 ? await this.insights.trending(8) : [];

    // Solo se registra la primera página (las siguientes son scroll de la misma búsqueda)
    if (off === 0) {
      void this.insights
        .logSearch({
          query,
          normalized: outcome.normalized,
          resultsCount: total,
          topDistance: outcome.topDistance,
          source: SOURCES.includes(source as SearchSource) ? (source as SearchSource) : 'text',
          visitorId: visitorId && UUID.test(visitorId) ? visitorId : null,
        })
        .catch(() => undefined);
    }

    return { data, total, suggestions };
  }
}

/** Tendencias, recomendaciones y registro de interacciones: /api/insights */
@Controller('insights')
export class InsightsController {
  constructor(private readonly insights: InsightsService) {}

  @Post('events')
  @HttpCode(204)
  async event(@Body() dto: ProductEventDto) {
    await this.insights.recordEvent(dto);
  }

  @Get('trending')
  trending(@Query('limit') limit?: string, @Query('days') days?: string) {
    return this.insights.trending(intParam(limit, 8, 1, 24), intParam(days, 14, 1, 90));
  }

  @Get('popular-queries')
  popularQueries(@Query('limit') limit?: string, @Query('days') days?: string) {
    return this.insights.popularQueries(intParam(limit, 8, 1, 20), intParam(days, 30, 1, 90));
  }

  @Get('recommendations')
  recommendations(@Query('visitorId') visitorId?: string, @Query('limit') limit?: string) {
    if (!visitorId || !UUID.test(visitorId)) return [];
    return this.insights.recommendations(visitorId, intParam(limit, 12, 1, 24));
  }

  /** Estadísticas para el panel de administración. */
  @Get('stats')
  stats(@Query('days') days?: string) {
    return this.insights.stats(intParam(days, 30, 1, 180));
  }
}
