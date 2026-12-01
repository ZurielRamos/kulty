import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';
import { EmbeddingService } from './embedding.service';
import { VectorSearchService } from './vector-search.service';
import { ImageAnalysisService } from './image-analysis.service';
import { CloudinaryModule } from '../cloudinary/cloudinary.module';
import { MockupModule } from '../mockup/mockup.module';
import { MockupsModule } from '../mockups/mockups.module';
import { SettingsModule } from '../settings/settings.module';
import { Product } from './entities/product.entity';
import { SearchService } from './search.service';
import { SearchQuery } from '../insights/search-query.entity';
import { ProductEvent } from '../insights/product-event.entity';
import { InsightsService } from '../insights/insights.service';
import { InsightsController, SearchController } from '../insights/insights.controller';

@Module({
  imports: [TypeOrmModule.forFeature([Product, SearchQuery, ProductEvent]), MockupModule, MockupsModule, SettingsModule, CloudinaryModule],
  controllers: [ProductsController, SearchController, InsightsController],
  providers: [
    ProductsService,
    EmbeddingService,
    VectorSearchService,
    ImageAnalysisService,
    SearchService,
    InsightsService,
  ],
  exports: [ProductsService],
})
export class ProductsModule {}
