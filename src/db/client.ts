import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export type SqliteDatabase = Database.Database;

/**
 * 打开并初始化 SQLite 数据库连接。
 *
 * 【前端同学最容易疑惑的 3 个问题】
 * 1. 数据库接哪儿去了？
 *    SQLite 不是像 MySQL 那样需要单独启动一个服务进程，它就是一个本地文件（默认在项目根目录 `./data/agent.db`）。
 *    如果 `./data/` 文件夹还不存在，下面的 `fs.mkdirSync` 会帮你自动创建，然后直接打开/生成 `agent.db`。
 *
 * 2. 为什么运行后 data/ 目录下除了 agent.db，还会多出 `agent.db-wal` 和 `agent.db-shm`？
 *    因为我们开启了 `WAL（Write-Ahead Logging）` 模式。
 *    默认 SQLite 写入时会锁住整个文件，导致“一边跑 HTTP 服务、一边跑 CLI 查库”容易报 SQLITE_BUSY；
 *    开启 WAL 后，读写可以并发进行，性能大幅提升。这两个伴生文件是 SQLite 正常机制，已被 `.gitignore` 忽略。
 *
 * 3. `busy_timeout = 5000` 和 `foreign_keys = ON` 干嘛用的？
 *    - `busy_timeout = 5000`：万一两个进程同一毫秒写入，最多耐心等待 5 秒再重试，而不是直接抛错崩溃。
 *    - `foreign_keys = ON`：SQLite 默认关闭外键检查！必须显式开启，建表时的 `REFERENCES ... ON DELETE CASCADE` 才会真正生效。
 */
export function openDatabase(databasePath: string): SqliteDatabase {
  if (databasePath !== ':memory:') {
    const dir = path.dirname(databasePath);
    fs.mkdirSync(dir, { recursive: true });
  }

  // better-sqlite3 采用同步 C++ 原生绑定：在本地单机场景下比异步驱动更快、代码更直观、无回调地狱
  const db = new Database(databasePath);

  if (databasePath !== ':memory:') {
    db.pragma('journal_mode = WAL');
  }
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');

  return db;
}
