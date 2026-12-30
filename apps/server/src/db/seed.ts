/** Demo accounts and a small project. Safe to run more than once. */
import { eq } from 'drizzle-orm';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { connect } from './client.ts';
import { members, users } from './schema.ts';

const PASSWORD = process.env.SEED_PASSWORD;
if (!PASSWORD || PASSWORD.length < 10) {
  throw new Error('Set SEED_PASSWORD to at least 10 characters');
}

const FILES = [
  {
    path: 'main.py',
    content: `from inventory import low_stock, load

items = load("""apples,12
pears,3
plums,0""")

for name, count in low_stock(items, threshold=5):
    print(f"Reorder {name}: {count} left")
`,
  },
  {
    path: 'inventory.py',
    content: `def load(text):
    rows = (line.split(",") for line in text.splitlines())
    return {name: int(count) for name, count in rows}


def low_stock(items, threshold):
    return sorted((n, c) for n, c in items.items() if c < threshold)
`,
  },
  {
    path: 'examples/greet.js',
    content: `// Reads a name from the input box below the editor.
const name = require('fs').readFileSync(0, 'utf8').trim() || 'world';
console.log(\`Hello, \${name}!\`);
`,
  },
  {
    path: 'examples/Primes.java',
    content: `import java.util.stream.IntStream;

public class Primes {
    public static void main(String[] args) {
        IntStream.rangeClosed(2, 50)
            .filter(n -> IntStream.rangeClosed(2, (int) Math.sqrt(n)).allMatch(d -> n % d != 0))
            .forEach(n -> System.out.print(n + " "));
        System.out.println();
    }
}
`,
  },
];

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
    const project = await projects.create(ada.id, 'Stock checker', FILES);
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
