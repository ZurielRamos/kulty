import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Product } from './entities/product.entity';
import { EmbeddingService } from './embedding.service';
import { VectorSearchService } from './vector-search.service';
import { SettingsService } from '../settings/settings.service';

/** Palabras que aparecen en casi todos los productos y no ayudan a distinguir. */
const GENERIC_WORDS = new Set([
  'cuadro', 'cuadros', 'decorativo', 'decorativos', 'decorativa', 'decorativas', 'lienzo', 'lienzos',
]);

/** Abreviaturas que la gente escribe y no aparecen así en los productos. */
const SYNONYMS: [RegExp, string][] = [
  [/\bb\s*(&|\/|y)\s*n\b|\bbyn\b/g, 'blanco y negro'],
];

/** "COD-12", "cod 12", "#12" o "12" → 12 (el código que envía el mensaje de WhatsApp). */
const CODE_PATTERN = /^(?:cod(?:igo)?[\s\-#:.]*|#)?(\d{1,7})$/;

const VOCABULARY_TTL = 10 * 60 * 1000;
const RRF_K = 60;
const WEIGHTS = { lexical: 1, vector: 1, title: 0.6 };
const CANDIDATES = 100;
const MAX_RESULTS = 200;
const CACHE_TTL = 5 * 60 * 1000;
const CACHE_MAX = 200;

export interface SearchOutcome {
  /** IDs ordenados por relevancia (máximo 200). */
  ids: number[];
  /** Distancia coseno del mejor resultado semántico, si hubo búsqueda semántica. */
  topDistance: number | null;
  /** Texto normalizado usado como clave (para logs y recomendaciones). */
  normalized: string;
}

/** Normaliza una consulta: minúsculas, sin acentos, sin espacios repetidos, máximo 200 caracteres. */
export function normalizeQuery(query: string): string {
  return query
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

/**
 * Búsqueda híbrida: combina por Reciprocal Rank Fusion
 *  - texto completo en español (Postgres tsvector, tolera plurales),
 *  - similitud de título (pg_trgm, tolera errores de escritura),
 *  - búsqueda semántica (embeddings + pgvector), filtrada por un umbral de relevancia.
 * Si el servicio de embeddings falla, sigue funcionando solo con texto.
 */
@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name);
  private readonly resultCache = new Map<string, { at: number; outcome: SearchOutcome }>();
  private readonly embeddingCache = new Map<string, number[]>();
  private vocabulary: { at: number; words: Map<string, number> } | null = null;

  constructor(
    @InjectRepository(Product)
    private readonly productRepo: Repository<Product>,
    private readonly embeddingService: EmbeddingService,
    private readonly vectorSearch: VectorSearchService,
    private readonly settings: SettingsService,
  ) {}

  /** Invalida resultados y vocabulario (llamar cuando se crea, edita o borra un producto). */
  clearCaches() {
    this.resultCache.clear();
    this.vocabulary = null;
  }

  async search(query: string, limit = 20, offset = 0): Promise<{ data: Product[]; total: number; outcome: SearchOutcome }> {
    const outcome = await this.rank(query);
    const pageIds = outcome.ids.slice(offset, offset + limit);
    return { data: await this.loadInOrder(pageIds), total: outcome.ids.length, outcome };
  }

  /** Productos en el orden de los IDs dados (omite los que ya no estén activos). */
  async loadInOrder(ids: number[]): Promise<Product[]> {
    if (ids.length === 0) return [];
    const products = await this.productRepo.find({ where: { id: In(ids), isActive: true } });
    const byId = new Map(products.map((p) => [p.id, p]));
    return ids.map((id) => byId.get(id)).filter((p): p is Product => !!p);
  }

  /** Embedding de una consulta: memoria → tabla query_embeddings → OpenRouter. */
  async getQueryEmbedding(normalized: string): Promise<number[] | null> {
    const inMemory = this.embeddingCache.get(normalized);
    if (inMemory) return inMemory;
    try {
      let embedding = await this.vectorSearch.getQueryEmbedding(normalized);
      if (!embedding) {
        embedding = await this.embeddingService.generateEmbedding(normalized);
        await this.vectorSearch.saveQueryEmbedding(normalized, embedding);
      }
      if (this.embeddingCache.size >= CACHE_MAX) {
        this.embeddingCache.delete(this.embeddingCache.keys().next().value as string);
      }
      this.embeddingCache.set(normalized, embedding);
      return embedding;
    } catch (e) {
      this.logger.warn(`Sin embedding para "${normalized}", se usa solo búsqueda por texto: ${(e as Error).message}`);
      return null;
    }
  }

  private async rank(query: string): Promise<SearchOutcome> {
    let normalized = normalizeQuery(query);
    for (const [pattern, replacement] of SYNONYMS) normalized = normalized.replace(pattern, replacement);

    const cached = this.resultCache.get(normalized);
    if (cached && Date.now() - cached.at < CACHE_TTL) return cached.outcome;

    const outcome = normalized ? await this.computeRank(normalized) : { ids: [], topDistance: null, normalized };

    if (this.resultCache.size >= CACHE_MAX) {
      this.resultCache.delete(this.resultCache.keys().next().value as string);
    }
    this.resultCache.set(normalized, { at: Date.now(), outcome });
    return outcome;
  }

  private async computeRank(normalized: string): Promise<SearchOutcome> {
    // Si la consulta es solo un código ("COD-12", "12"), devolver únicamente ese producto
    const codeMatch = await this.findByCode(normalized);
    if (codeMatch !== null) return { ids: [codeMatch], topDistance: null, normalized };

    const words = normalized.split(/[^a-z0-9]+/).filter((w) => w && !GENERIC_WORDS.has(w));

    // Solo palabras genéricas ("cuadros", "cuadros decorativos"): mostrar el catálogo
    if (words.length === 0) {
      const latest = await this.productRepo.find({
        select: { id: true },
        where: { isActive: true },
        order: { createdAt: 'DESC' },
        take: MAX_RESULTS,
      });
      return { ids: latest.map((p) => p.id), topDistance: null, normalized };
    }

    // Corrige errores de escritura contra el vocabulario del catálogo ("abstarcto" → "abstracto")
    const corrected = await this.correctWords(words);
    const terms = [...new Set([...words, ...corrected])].join(' ');

    const [lexical, title, vector] = await Promise.all([
      this.vectorSearch.searchLexical(terms, CANDIDATES).catch((e) => this.fail('texto', e)),
      this.vectorSearch.searchTitleSimilarity(words.join(' '), CANDIDATES / 2).catch((e) => this.fail('título', e)),
      this.semanticCandidates(normalized),
    ]);

    const scores = new Map<number, number>();
    const add = (ids: number[], weight: number) =>
      ids.forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + weight / (RRF_K + rank + 1)));

    add(lexical.map((r) => r.productId), WEIGHTS.lexical);
    add(title.map((r) => r.productId), WEIGHTS.title);
    add(vector.relevant, WEIGHTS.vector);

    const ids = [...scores.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_RESULTS)
      .map(([id]) => id);

    return { ids, topDistance: vector.topDistance, normalized };
  }

  /** Candidatos semánticos que pasan el umbral de relevancia. */
  private async semanticCandidates(normalized: string): Promise<{ relevant: number[]; topDistance: number | null }> {
    const embedding = await this.getQueryEmbedding(normalized);
    if (!embedding) return { relevant: [], topDistance: null };
    try {
      const rows = await this.vectorSearch.searchWithDistance(embedding, CANDIDATES);
      if (rows.length === 0) return { relevant: [], topDistance: null };
      const { maxDistance, margin } = this.thresholds();
      const best = rows[0].distance;
      const relevant = rows
        .filter((r) => r.distance <= maxDistance && r.distance <= best + margin)
        .map((r) => r.productId);
      return { relevant, topDistance: best };
    } catch (e) {
      this.fail('semántica', e);
      return { relevant: [], topDistance: null };
    }
  }

  /**
   * Umbrales configurables desde Settings:
   * - SEARCH_MAX_DISTANCE: distancia coseno máxima aceptada (0 = idéntico, 2 = opuesto).
   * - SEARCH_DISTANCE_MARGIN: cuánto más lejos que el mejor resultado se acepta.
   */
  thresholds() {
    const num = (key: string, fallback: number) => {
      const v = parseFloat(this.settings.get(key));
      return Number.isFinite(v) && v > 0 ? v : fallback;
    };
    // Valores por defecto calibrados con un catálogo de prueba; revisar con datos reales en el admin
    return { maxDistance: num('SEARCH_MAX_DISTANCE', 0.4), margin: num('SEARCH_DISTANCE_MARGIN', 0.08) };
  }

  /** Palabras del catálogo (título, categoría, estilo, descripción) con su frecuencia. */
  private async getVocabulary(): Promise<Map<string, number>> {
    if (this.vocabulary && Date.now() - this.vocabulary.at < VOCABULARY_TTL) return this.vocabulary.words;
    const rows: { text: string }[] = await this.productRepo.query(
      `SELECT concat_ws(' ', title, replace(category, '_', ' '), replace(style, '_', ' '), description, "altText") AS text
       FROM products WHERE "isActive" = true`,
    );
    const words = new Map<string, number>();
    for (const { text } of rows) {
      for (const w of normalizeQuery(text).split(/[^a-z0-9]+/)) {
        if (w.length >= 4) words.set(w, (words.get(w) ?? 0) + 1);
      }
    }
    this.vocabulary = { at: Date.now(), words };
    return words;
  }

  /** Para cada palabra que no está en el catálogo, la más parecida (máx. 1 error si ≤5 letras, 2 si más). */
  private async correctWords(words: string[]): Promise<string[]> {
    const vocabulary = await this.getVocabulary().catch(() => new Map<string, number>());
    if (vocabulary.size === 0) return [];
    const out: string[] = [];
    for (const word of words) {
      if (word.length < 4 || vocabulary.has(word) || /^\d+$/.test(word)) continue;
      const maxDistance = word.length <= 5 ? 1 : 2;
      let best: { word: string; distance: number; freq: number } | null = null;
      for (const [candidate, freq] of vocabulary) {
        if (Math.abs(candidate.length - word.length) > maxDistance) continue;
        const distance = damerauLevenshtein(word, candidate, maxDistance);
        if (distance > maxDistance) continue;
        if (!best || distance < best.distance || (distance === best.distance && freq > best.freq)) {
          best = { word: candidate, distance, freq };
        }
      }
      if (best) out.push(best.word);
    }
    return out;
  }

  private async findByCode(normalized: string): Promise<number | null> {
    const match = normalized.replace(/\s+/g, ' ').match(CODE_PATTERN);
    if (!match) return null;
    const id = Number(match[1]);
    const exists = await this.productRepo.exists({ where: { id, isActive: true } });
    return exists ? id : null;
  }

  private fail<T>(kind: string, e: unknown): T[] {
    this.logger.error(`Fallo en búsqueda por ${kind}: ${(e as Error).message}`);
    return [];
  }
}

/** Distancia de edición con transposiciones (corta en cuanto supera `max`). */
function damerauLevenshtein(a: string, b: string, max: number): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d: number[][] = Array.from({ length: rows }, (_, i) => {
    const row = new Array<number>(cols).fill(0);
    row[0] = i;
    return row;
  });
  for (let j = 0; j < cols; j++) d[0][j] = j;
  for (let i = 1; i < rows; i++) {
    let rowMin = Infinity;
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
      rowMin = Math.min(rowMin, d[i][j]);
    }
    if (rowMin > max) return max + 1;
  }
  return d[rows - 1][cols - 1];
}
