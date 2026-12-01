import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

export type SearchSource = 'text' | 'voice' | 'chip';

/** Registro de cada búsqueda (primera página) hecha en la tienda. */
@Entity('search_queries')
export class SearchQuery {
  @PrimaryGeneratedColumn()
  id: number;

  /** Texto tal como lo escribió el usuario. */
  @Column({ type: 'varchar', length: 200 })
  query: string;

  /** Texto normalizado (minúsculas, sin acentos ni espacios extra) para agrupar. */
  @Index()
  @Column({ type: 'varchar', length: 200 })
  normalized: string;

  @Column({ type: 'int' })
  resultsCount: number;

  /** Distancia coseno del mejor resultado semántico (sirve para calibrar el umbral). */
  @Column({ type: 'float', nullable: true })
  topDistance: number | null;

  @Column({ type: 'varchar', length: 10, default: 'text' })
  source: SearchSource;

  /** Identificador anónimo del navegador (UUID en localStorage). */
  @Index()
  @Column({ type: 'varchar', length: 36, nullable: true })
  visitorId: string | null;

  @Index()
  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
