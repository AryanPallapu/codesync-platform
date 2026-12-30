/** Demo accounts and a small project. Safe to run more than once. */
import { eq } from 'drizzle-orm';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { EXAMPLE_FILES, EXAMPLE_NAME } from '../projects/example.ts';
import { connect } from './client.ts';
import { members, users } from './schema.ts';

const PASSWORD = process.env.SEED_PASSWORD;
if (!PASSWORD || PASSWORD.length < 10) {
  throw new Error('Set SEED_PASSWORD to at least 10 characters');
}

const config = loadConfig();
const { http, auth, projects } = await createApp(config);
const { db, pool } = connect(config.DATABASE_URL);
try {
  const [existing] = await db.select().from(users).where(eq(users.email, 'ada@example.com'));
  if (existing) {
    console.log('Already seeded');
  } else {
    const ada = await auth.register({ email: 'ada@example.com', name: 'Ada', password: PASSWORD });
    const lin = await auth.register({ email: 'lin@example.com', name: 'Lin', password: PASSWORD });
    const sam = await auth.register({ email: 'sam@example.com', name: 'Sam', password: PASSWORD });
    const project = await projects.create(ada.id, EXAMPLE_NAME, EXAMPLE_FILES);
    await db.insert(members).values([
      { projectId: project.id, userId: lin.id, role: 'editor' },
      { projectId: project.id, userId: sam.id, role: 'viewer' },
    ]);
    await projects.saveVersion(project.id, ada.id, 'First working version');
    console.log(
      'Seeded ada@example.com (owner), lin@example.com (editor), sam@example.com (viewer)',
    );
  }
} finally {
  await pool.end();
  await http.close();
}
