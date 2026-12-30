import type { VersionFile } from '@codesync/shared';

export const EXAMPLE_NAME = 'Stock checker';

/** A small project with something to read, edit and run in each language. */
export const EXAMPLE_FILES: VersionFile[] = [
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
