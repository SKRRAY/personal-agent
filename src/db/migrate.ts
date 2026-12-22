import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SqliteDatabase } from './client.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

/**
 * 数据库版本迁移器（Database Migration Runner）。
 *
 * 【为什么后端项目都需要 Migration，而不是手动建表？】
 * 1. 你以后要加新表（比如 Phase 2 的 `trd_documents` 表）或给旧表加字段时，
 *    只需要在 `src/db/migrations/` 目录下新建 `002_add_trd.sql`。
 * 2. 每次服务启动都会调用本函数：
 *    - 先查 `schema_migrations` 表，看哪些版本已经执行过；
 *    - 只执行尚未跑过的新 `.sql` 文件；
 *    - 每个文件包在 `db.transaction(...)` 事务里：要么建表+打卡全部成功，要么失败整体回滚，不会把库改坏一半。
 * 3. 这样你换一台电脑 `git clone` 下来，直接 `pnpm dev` 就能自动拉齐最新表结构。
 */
export function runMigrations(
  db: SqliteDatabase,
  migrationsDir: string = path.join(__dirname, 'migrations'),
): MigrationResult {
  // 记录“哪些 SQL 迁移文件已经执行过”的账本表
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations')
    .all() as Array<{ version: string }>;
  const alreadyApplied = new Set(appliedRows.map((row) => row.version));

  // 按文件名顺序排序（001_xxx.sql -> 002_xxx.sql），保证迁移按历史先后顺序执行
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const file of files) {
    if (alreadyApplied.has(file)) {
      skipped.push(file);
      continue;
    }

    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');

    // 使用事务确保“执行建表 SQL”和“记录迁移版本号”原子性完成
    const applyTransaction = db.transaction(() => {
      db.exec(sql);
      db.prepare(
        'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)',
      ).run(file, new Date().toISOString());
    });

    applyTransaction();
    applied.push(file);
  }

  return { applied, skipped };
}
