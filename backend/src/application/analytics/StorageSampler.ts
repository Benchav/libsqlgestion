import { AppDataSource } from '../../infrastructure/db/data-source';
import { Database } from '../../domain/entities/Database';
import { resolveDatabaseStorage } from '../databases/database-storage';
import { analyticsCollector } from './AnalyticsCollector';
import { getAnalyticsConfig } from './analytics-config';

export class StorageSampler {
  private databaseRepo = AppDataSource.getRepository(Database);
  private timer: NodeJS.Timeout | null = null;
  private initialTimer: NodeJS.Timeout | null = null;

  start() {
    const config = getAnalyticsConfig();
    if (!config.enabled || this.timer) return;

    const tick = () => {
      void this.sample();
    };
    this.initialTimer = setTimeout(tick, 60_000);
    this.initialTimer.unref?.();
    this.timer = setInterval(tick, config.storageSampleMinutes * 60_000);
    this.timer.unref?.();
  }

  stop() {
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async sample() {
    const databases = await this.databaseRepo.find({ relations: ['project'] });
    for (const database of databases) {
      const storage = await resolveDatabaseStorage(database);
      analyticsCollector.recordStorage({
        databaseId: database.id,
        projectId: database.project?.id,
        sizeBytes: storage.available ? storage.bytes : 0,
      });
    }
  }
}
