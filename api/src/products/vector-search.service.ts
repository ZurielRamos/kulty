import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';

/**
 * Tablas e índices de búsqueda que TypeORM NO conoce, para que `synchronize`
 * nunca los toque (ni borre). Todo se crea con IF NOT EXISTS y nunca se hace DROP:
 *
 * - product_embeddings: embedding semántico de cada producto (+ índice HNSW).
 * - product_search:     documento de texto completo (tsvector) y título normalizado
 *                       para búsqueda por palabras y por similitud de texto (pg_trgm).
 * - query_embeddings:   caché persistente de embeddings de consultas de búsqueda.
 */
/** Subir este número cuando cambie el contenido de los documentos de búsqueda: se regeneran al arrancar. */
const SEARCH_DOC_VERSION = 3;
/** Similitud mínima (0-1) para la coincidencia aproximada de palabras (errores de escritura). */
const WORD_SIMILARITY_THRESHOLD = 0.5;

@Injectable()
export class VectorSearchService implements OnModuleInit {
  private readonly logger = new Logger(VectorSearchService.name);
  /** false si la base no tiene unaccent/pg_trgm (la búsqueda sigue funcionando sin ellas). */
  private hasUnaccent = false;
  private hasTrgm = false;

  constructor(private readonly dataSource: DataSource) {}

  async onModuleInit() {
    await this.dataSource.query('CREATE EXTENSION IF NOT EXISTS vector');
    this.hasUnaccent = await this.tryExtension('unaccent');
    this.hasTrgm = await this.tryExtension('pg_trgm');

    // Tabla separada que TypeORM no gestiona = nunca se borra
    await this.dataSource.query(`
      CREATE TABLE IF NOT EXISTS product_embeddings (
        product_id INTEGER PRIMARY KEY,
        embedding vector(768) NOT NULL
      )
    `);
    // Índice HNSW para distancia coseno (el operador <=> que usan las búsquedas)
    await this.dataSource.query(`
      CREATE INDEX IF NOT EXISTS product_embeddings_embedding_hnsw
      ON product_embeddings USING hnsw (embedding vector_cosine_ops)
    `);

    await this.dataSource.query(`
      CREATE TABLE IF NOT EXISTS product_search (
        product_id INTEGER PRIMARY KEY,
        document tsvector NOT NULL,
        title_norm text NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await this.dataSource.query(
      'ALTER TABLE product_search ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 0',
    );
    await this.dataSource.query(
      'CREATE INDEX IF NOT EXISTS product_search_document_gin ON product_search USING gin (document)',
    );
    if (this.hasTrgm) {
      await this.dataSource.query(
        'CREATE INDEX IF NOT EXISTS product_search_title_trgm ON product_search USING gin (title_norm gin_trgm_ops)',
      );
    }

    await this.dataSource.query(`
      CREATE TABLE IF NOT EXISTS query_embeddings (
        query text PRIMARY KEY,
        embedding vector(768) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const refreshed = await this.refreshStaleSearchDocs();
    this.logger.log(
      `Búsqueda lista (unaccent: ${this.hasUnaccent}, pg_trgm: ${this.hasTrgm}, documentos actualizados: ${refreshed})`,
    );
  }

  private async tryExtension(name: string): Promise<boolean> {
    try {
      await this.dataSource.query(`CREATE EXTENSION IF NOT EXISTS ${name}`);
      return true;
    } catch (e) {
      this.logger.warn(`Extensión ${name} no disponible: ${(e as Error).message}`);
      return false;
    }
  }

  /** Expresión SQL que normaliza texto (minúsculas y, si se puede, sin acentos). */
  norm(expr: string): string {
    return this.hasUnaccent ? `lower(unaccent(${expr}))` : `lower(${expr})`;
  }

  get trigramAvailable() {
    return this.hasTrgm;
  }

  // ---------- Embeddings de productos ----------

  async upsertEmbedding(productId: number, embedding: number[]) {
    const vectorStr = `[${embedding.join(',')}]`;
    await this.dataSource.query(
      `INSERT INTO product_embeddings (product_id, embedding)
       VALUES ($1, $2::vector)
       ON CONFLICT (product_id) DO UPDATE SET embedding = $2::vector`,
      [productId, vectorStr],
    );
  }

  async deleteEmbedding(productId: number) {
    await this.dataSource.query('DELETE FROM product_embeddings WHERE product_id = $1', [productId]);
  }

  /**
   * Productos activos más cercanos a un embedding, con su distancia coseno (0 = idéntico).
   * Usa el índice HNSW con escaneo iterativo para que el filtro de activos y el OFFSET
   * no recorten resultados.
   */
  async searchWithDistance(
    queryEmbedding: number[],
    limit = 10,
    offset = 0,
    excludeIds: number[] = [],
  ): Promise<{ productId: number; distance: number }[]> {
    const vectorStr = `[${queryEmbedding.join(',')}]`;
    return this.dataSource.transaction(async (m: EntityManager) => {
      await m.query(`SET LOCAL hnsw.ef_search = ${Math.min(1000, Math.max(100, limit + offset))}`);
      await m.query(`SET LOCAL hnsw.iterative_scan = relaxed_order`);
      const rows: { product_id: number; distance: string }[] = await m.query(
        `SELECT e.product_id, e.embedding <=> $1::vector AS distance
         FROM product_embeddings e
         WHERE EXISTS (SELECT 1 FROM products p WHERE p.id = e.product_id AND p."isActive" = true)
           AND NOT (e.product_id = ANY($4::int[]))
         ORDER BY e.embedding <=> $1::vector
         LIMIT $2 OFFSET $3`,
        [vectorStr, limit, offset, excludeIds],
      );
      // relaxed_order puede devolver el orden ligeramente alterado
      return rows
        .map((r) => ({ productId: r.product_id, distance: Number(r.distance) }))
        .sort((a, b) => a.distance - b.distance);
    });
  }

  async searchSimilar(queryEmbedding: number[], limit = 10, offset = 0): Promise<number[]> {
    const rows = await this.searchWithDistance(queryEmbedding, limit, offset);
    return rows.map((r) => r.productId);
  }

  async getEmbedding(productId: number): Promise<number[] | null> {
    const rows = await this.dataSource.query(
      'SELECT embedding FROM product_embeddings WHERE product_id = $1',
      [productId],
    );
    if (rows.length === 0) return null;
    return parseVector(rows[0].embedding);
  }

  async getEmbeddings(productIds: number[]): Promise<Map<number, number[]>> {
    if (productIds.length === 0) return new Map();
    const rows: { product_id: number; embedding: string | number[] }[] = await this.dataSource.query(
      'SELECT product_id, embedding FROM product_embeddings WHERE product_id = ANY($1::int[])',
      [productIds],
    );
    return new Map(rows.map((r) => [r.product_id, parseVector(r.embedding)]));
  }

  /** Productos activos sin embedding (no aparecen en la búsqueda semántica). */
  async findMissingEmbeddings(): Promise<{ id: number; title: string }[]> {
    return this.dataSource.query(
      `SELECT p.id, p.title FROM products p
       WHERE p."isActive" = true
         AND NOT EXISTS (SELECT 1 FROM product_embeddings e WHERE e.product_id = p.id)
       ORDER BY p.id`,
    );
  }

  // ---------- Documentos de texto completo ----------

  /** Recalcula el documento de búsqueda de un producto a partir de la tabla products. */
  async upsertSearchDoc(productId: number) {
    await this.dataSource.query(this.searchDocSql('WHERE p.id = $1'), [productId]);
  }

  async deleteSearchDoc(productId: number) {
    await this.dataSource.query('DELETE FROM product_search WHERE product_id = $1', [productId]);
  }

  /** Crea o actualiza los documentos que faltan o quedaron desactualizados. */
  async refreshStaleSearchDocs(): Promise<number> {
    const rows = await this.dataSource.query(
      this.searchDocSql(
        `WHERE NOT EXISTS (
           SELECT 1 FROM product_search s
           WHERE s.product_id = p.id AND s.updated_at >= p."updatedAt" AND s.version >= ${SEARCH_DOC_VERSION}
         )`,
      ) + ' RETURNING product_id',
    );
    // Documentos huérfanos (producto borrado)
    await this.dataSource.query(
      'DELETE FROM product_search s WHERE NOT EXISTS (SELECT 1 FROM products p WHERE p.id = s.product_id)',
    );
    return rows.length;
  }

  private searchDocSql(where: string): string {
    const n = (e: string) => this.norm(`coalesce(${e}, '')`);
    return `
      INSERT INTO product_search (product_id, document, title_norm, updated_at, version)
      SELECT p.id,
        setweight(to_tsvector('spanish', ${n('p.title')}), 'A') ||
        setweight(to_tsvector('spanish', ${n(`replace(p.category, '_', ' ') || ' ' || replace(p.style, '_', ' ')`)}), 'B') ||
        setweight(to_tsvector('spanish', ${n(`p.description || ' ' || coalesce(p."altText", '')`)}), 'C') ||
        setweight(to_tsvector('spanish', ${n('p."embeddingText"')}), 'D'),
        ${n('p.title')},
        now(),
        ${SEARCH_DOC_VERSION}
      FROM products p
      ${where}
      ON CONFLICT (product_id) DO UPDATE
        SET document = EXCLUDED.document, title_norm = EXCLUDED.title_norm,
            updated_at = EXCLUDED.updated_at, version = EXCLUDED.version`;
  }

  /**
   * Búsqueda por palabras (OR entre términos, ordenada por cuántos y cuáles coinciden).
   * `terms` ya viene normalizado y sin palabras genéricas.
   */
  async searchLexical(terms: string, limit = 100): Promise<{ productId: number; rank: number }[]> {
    if (!terms.trim()) return [];
    const rows: { product_id: number; rank: string }[] = await this.dataSource.query(
      `WITH q AS (
         SELECT nullif(replace(plainto_tsquery('spanish', $1)::text, '&', '|'), '')::tsquery AS query
       )
       SELECT s.product_id, ts_rank_cd(s.document, q.query, 32) AS rank
       FROM product_search s, q
       WHERE q.query IS NOT NULL AND s.document @@ q.query
         AND EXISTS (SELECT 1 FROM products p WHERE p.id = s.product_id AND p."isActive" = true)
       ORDER BY rank DESC
       LIMIT $2`,
      [terms, limit],
    );
    return rows.map((r) => ({ productId: r.product_id, rank: Number(r.rank) }));
  }

  /** Coincidencia aproximada con el título (títulos incompletos o mal escritos). */
  async searchTitleSimilarity(text: string, limit = 50): Promise<{ productId: number; score: number }[]> {
    if (!this.hasTrgm || text.trim().length < 5) return [];
    return this.dataSource.transaction(async (m: EntityManager) => {
      await m.query(`SET LOCAL pg_trgm.word_similarity_threshold = ${WORD_SIMILARITY_THRESHOLD}`);
      const rows: { product_id: number; score: string }[] = await m.query(
        `SELECT s.product_id, word_similarity($1, s.title_norm) AS score
         FROM product_search s
         WHERE $1 <% s.title_norm
           AND EXISTS (SELECT 1 FROM products p WHERE p.id = s.product_id AND p."isActive" = true)
         ORDER BY score DESC
         LIMIT $2`,
        [text, limit],
      );
      return rows.map((r) => ({ productId: r.product_id, score: Number(r.score) }));
    });
  }

  // ---------- Caché persistente de embeddings de consultas ----------

  async getQueryEmbedding(query: string): Promise<number[] | null> {
    const rows = await this.dataSource.query('SELECT embedding FROM query_embeddings WHERE query = $1', [query]);
    return rows.length ? parseVector(rows[0].embedding) : null;
  }

  async getQueryEmbeddings(queries: string[]): Promise<Map<string, number[]>> {
    if (queries.length === 0) return new Map();
    const rows: { query: string; embedding: string | number[] }[] = await this.dataSource.query(
      'SELECT query, embedding FROM query_embeddings WHERE query = ANY($1::text[])',
      [queries],
    );
    return new Map(rows.map((r) => [r.query, parseVector(r.embedding)]));
  }

  async saveQueryEmbedding(query: string, embedding: number[]) {
    await this.dataSource.query(
      `INSERT INTO query_embeddings (query, embedding) VALUES ($1, $2::vector)
       ON CONFLICT (query) DO NOTHING`,
      [query, `[${embedding.join(',')}]`],
    );
  }
}

/** pgvector devuelve el vector como string "[0.1,0.2,...]". */
function parseVector(raw: string | number[]): number[] {
  return typeof raw === 'string' ? JSON.parse(raw) : raw;
}
