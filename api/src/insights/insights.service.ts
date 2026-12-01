import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { SearchQuery, SearchSource } from './search-query.entity';
import { ProductEvent, ProductEventType } from './product-event.entity';
import { Product } from '../products/entities/product.entity';
import { SearchService } from '../products/search.service';
import { VectorSearchService } from '../products/vector-search.service';

/** Peso de cada interacción para tendencias y recomendaciones. */
const EVENT_WEIGHTS: Record<ProductEventType, number> = {
  view: 1,
  search_click: 2,
  favorite: 3,
  whatsapp: 5,
};
const RETENTION_DAYS = 180;
const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class InsightsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(InsightsService.name);
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor(
    @InjectRepository(SearchQuery)
    private readonly searchRepo: Repository<SearchQuery>,
    @InjectRepository(ProductEvent)
    private readonly eventRepo: Repository<ProductEvent>,
    private readonly dataSource: DataSource,
    private readonly searchService: SearchService,
    private readonly vectorSearch: VectorSearchService,
  ) {}

  onModuleInit() {
    void this.cleanup();
    this.cleanupTimer = setInterval(() => void this.cleanup(), DAY_MS);
    this.cleanupTimer.unref();
  }

  onModuleDestroy() {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }

  /** Borra registros con más de 180 días. */
  private async cleanup() {
    try {
      const cutoff = new Date(Date.now() - RETENTION_DAYS * DAY_MS);
      await this.searchRepo.createQueryBuilder().delete().where('"createdAt" < :cutoff', { cutoff }).execute();
      await this.eventRepo.createQueryBuilder().delete().where('"createdAt" < :cutoff', { cutoff }).execute();
    } catch (e) {
      this.logger.warn(`No se pudo limpiar el historial: ${(e as Error).message}`);
    }
  }

  // ---------- Registro ----------

  async logSearch(data: {
    query: string;
    normalized: string;
    resultsCount: number;
    topDistance: number | null;
    source: SearchSource;
    visitorId: string | null;
  }) {
    await this.searchRepo.insert({ ...data, query: data.query.slice(0, 200) });
  }

  async recordEvent(data: { productId: number; type: ProductEventType; visitorId: string; query?: string | null }) {
    const exists = await this.dataSource.query('SELECT 1 FROM products WHERE id = $1 AND "isActive" = true', [
      data.productId,
    ]);
    if (exists.length === 0) return;
    await this.eventRepo.insert({ ...data, query: data.query?.slice(0, 200) ?? null });
  }

  // ---------- Tendencias ----------

  /**
   * Productos con más interacción reciente. Cada visitante cuenta una vez por producto
   * y tipo de evento, para que nadie infle una tendencia recargando la página.
   */
  async trendingIds(limit = 8, days = 14): Promise<{ productId: number; score: number }[]> {
    const weights = Object.entries(EVENT_WEIGHTS)
      .map(([type, w]) => `WHEN '${type}' THEN ${w}`)
      .join(' ');
    const rows: { productId: number; score: string }[] = await this.dataSource.query(
      `SELECT d."productId", SUM(CASE d.type ${weights} ELSE 0 END) AS score
       FROM (
         SELECT DISTINCT e."productId", e.type, e."visitorId"
         FROM product_events e
         WHERE e."createdAt" > now() - make_interval(days => $2)
       ) d
       JOIN products p ON p.id = d."productId" AND p."isActive" = true
       GROUP BY d."productId"
       ORDER BY score DESC, d."productId" DESC
       LIMIT $1`,
      [limit, days],
    );
    return rows.map((r) => ({ productId: r.productId, score: Number(r.score) }));
  }

  async trending(limit = 8, days = 14): Promise<Product[]> {
    const rows = await this.trendingIds(limit, days);
    return this.searchService.loadInOrder(rows.map((r) => r.productId));
  }

  /**
   * Búsquedas con resultados que hicieron al menos `minVisitors` visitantes distintos.
   * Excluye búsquedas anónimas (sin visitorId) y las que son solo un código de producto.
   */
  async popularQueries(limit = 8, days = 30, minVisitors = 2): Promise<{ query: string; visitors: number }[]> {
    const rows: { query: string; visitors: string }[] = await this.dataSource.query(
      `SELECT mode() WITHIN GROUP (ORDER BY lower(trim(query))) AS query, COUNT(DISTINCT "visitorId") AS visitors
       FROM search_queries
       WHERE "createdAt" > now() - make_interval(days => $2)
         AND "resultsCount" > 0
         AND "visitorId" IS NOT NULL
         AND normalized !~ '^(cod(igo)?|#)?[\\s#:.-]*[0-9]+$'
       GROUP BY normalized
       HAVING COUNT(DISTINCT "visitorId") >= $3
       ORDER BY visitors DESC, MAX("createdAt") DESC
       LIMIT $1`,
      [limit, days, minVisitors],
    );
    return rows.map((r) => ({ query: r.query, visitors: Number(r.visitors) }));
  }

  // ---------- Recomendaciones ----------

  /**
   * Productos para un visitante según sus últimas búsquedas y los cuadros que vio,
   * guardó o pidió (los más recientes pesan más). Devuelve [] si no hay historial.
   */
  async recommendations(visitorId: string, limit = 12): Promise<Product[]> {
    const [queries, events]: [{ normalized: string }[], { productId: number; type: ProductEventType }[]] =
      await Promise.all([
        this.dataSource.query(
          `SELECT normalized FROM search_queries
           WHERE "visitorId" = $1 AND "resultsCount" > 0 AND "createdAt" > now() - interval '30 days'
           GROUP BY normalized ORDER BY MAX("createdAt") DESC LIMIT 5`,
          [visitorId],
        ),
        this.dataSource.query(
          `SELECT "productId", type FROM product_events
           WHERE "visitorId" = $1 AND "createdAt" > now() - interval '30 days'
           ORDER BY "createdAt" DESC LIMIT 30`,
          [visitorId],
        ),
      ]);
    if (queries.length === 0 && events.length === 0) return [];

    const seenIds = [...new Set(events.map((e) => e.productId))];
    const [productVectors, queryVectors] = await Promise.all([
      this.vectorSearch.getEmbeddings(seenIds),
      this.vectorSearch.getQueryEmbeddings(queries.map((q) => q.normalized)),
    ]);

    const weighted: { vector: number[]; weight: number }[] = [];
    events.forEach((e, i) => {
      const v = productVectors.get(e.productId);
      if (v) weighted.push({ vector: v, weight: EVENT_WEIGHTS[e.type] * 0.9 ** i });
    });
    queries.forEach((q, i) => {
      const v = queryVectors.get(q.normalized);
      if (v) weighted.push({ vector: v, weight: 2 * 0.8 ** i });
    });
    if (weighted.length === 0) return [];

    const centroid = weightedCentroid(weighted);
    const rows = await this.vectorSearch.searchWithDistance(centroid, limit, 0, seenIds);
    return this.searchService.loadInOrder(rows.map((r) => r.productId));
  }

  // ---------- Estadísticas para el admin ----------

  async stats(days = 30) {
    const params = [days];
    const since = `"createdAt" > now() - make_interval(days => $1)`;
    const [totals, topQueries, zeroResults, distance, trending] = await Promise.all([
      this.dataSource.query(
        `SELECT COUNT(*)::int AS searches,
                COUNT(DISTINCT "visitorId")::int AS visitors,
                COUNT(*) FILTER (WHERE "resultsCount" = 0)::int AS "zeroResults",
                COUNT(*) FILTER (WHERE source = 'voice')::int AS voice
         FROM search_queries WHERE ${since}`,
        params,
      ),
      this.dataSource.query(
        `SELECT normalized AS query, COUNT(*)::int AS count,
                COUNT(DISTINCT "visitorId")::int AS visitors,
                ROUND(AVG("resultsCount"))::int AS "avgResults",
                MAX("createdAt") AS "lastSearchedAt"
         FROM search_queries WHERE ${since}
         GROUP BY normalized ORDER BY count DESC LIMIT 50`,
        params,
      ),
      this.dataSource.query(
        `SELECT normalized AS query, COUNT(*)::int AS count, MAX("createdAt") AS "lastSearchedAt",
                ROUND(MIN("topDistance")::numeric, 3)::float AS "bestDistance"
         FROM search_queries WHERE ${since} AND "resultsCount" = 0
         GROUP BY normalized ORDER BY count DESC LIMIT 50`,
        params,
      ),
      this.dataSource.query(
        `SELECT ROUND(percentile_cont(0.5) WITHIN GROUP (ORDER BY "topDistance")::numeric, 3)::float AS median,
                ROUND(percentile_cont(0.9) WITHIN GROUP (ORDER BY "topDistance")::numeric, 3)::float AS p90
         FROM search_queries WHERE ${since} AND "topDistance" IS NOT NULL`,
        params,
      ),
      this.trendingIds(20, Math.min(days, 30)),
    ]);
    const products = await this.searchService.loadInOrder(trending.map((t) => t.productId));
    const scoreById = new Map(trending.map((t) => [t.productId, t.score]));
    return {
      days,
      totals: totals[0],
      topQueries,
      zeroResults,
      topDistance: distance[0],
      thresholds: this.searchService.thresholds(),
      trending: products.map((p) => ({ id: p.id, title: p.title, gallery: p.gallery, score: scoreById.get(p.id) ?? 0 })),
    };
  }
}

/** Promedio ponderado de vectores normalizados (dirección media de los intereses). */
function weightedCentroid(items: { vector: number[]; weight: number }[]): number[] {
  const dim = items[0].vector.length;
  const out = new Array<number>(dim).fill(0);
  for (const { vector, weight } of items) {
    const norm = Math.hypot(...vector) || 1;
    for (let i = 0; i < dim; i++) out[i] += (vector[i] / norm) * weight;
  }
  return out;
}
