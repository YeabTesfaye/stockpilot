import 'dotenv/config';
import { definePrismaConfig } from '@prisma/cli-engine';
import { defineConfig as ormConfig } from '@prisma/orm-postgres/config';

// The Prisma CLI only runs migrations, so it connects as the schema owner.
// The app itself never uses this URL: it connects as the `app` role through
// DATABASE_URL (see server/db.ts).
export default definePrismaConfig({
  orm: ormConfig({
    contract: './prisma/schema.prisma',
    db: {
      connection: process.env['ADMIN_DATABASE_URL']!,
    },
  }),
});
