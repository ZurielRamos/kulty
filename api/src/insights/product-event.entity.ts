import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

export const PRODUCT_EVENT_TYPES = ['view', 'search_click', 'favorite', 'whatsapp'] as const;
export type ProductEventType = (typeof PRODUCT_EVENT_TYPES)[number];

/** Interacciones con productos, para tendencias y recomendaciones. */
@Entity('product_events')
@Index(['visitorId', 'createdAt'])
export class ProductEvent {
  @PrimaryGeneratedColumn()
  id: number;

  @Index()
  @Column({ type: 'int' })
  productId: number;

  @Column({ type: 'varchar', length: 20 })
  type: ProductEventType;

  @Column({ type: 'varchar', length: 36 })
  visitorId: string;

  /** Búsqueda desde la que se hizo clic (solo para search_click). */
  @Column({ type: 'varchar', length: 200, nullable: true })
  query: string | null;

  @Index()
  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
