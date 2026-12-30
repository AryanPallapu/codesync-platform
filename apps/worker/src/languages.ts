import type { Language } from '@codesync/shared';

interface Runner {
  image: string;
  /** Shell script run from the project folder, with the entry file's path in $1. */
  script: string;
  /** Extra time allowed for compiling and starting a runtime. */
  startupMs: number;
}

export const RUNNERS: Record<Language, Runner> = {
  python: {
    image: 'python:3.13-alpine',
    script: 'exec python -B -u "$1"',
    startupMs: 2000,
  },
  javascript: {
    image: 'node:22-alpine',
    // The heap limit leaves room for the rest of the process under the memory cap.
    script: 'exec node --max-old-space-size=160 "$1"',
    startupMs: 2000,
  },
  java: {
    image: 'eclipse-temurin:21-jdk-alpine',
    // Compile the entry file and whatever it uses from the project, then run its class,
    // whose full name is the package declaration plus the file name.
    script: `
      mkdir /tmp/classes
      javac -J-XX:TieredStopAtLevel=1 -d /tmp/classes -sourcepath "$(dirname "$1"):." "$1" || exit 1
      package=$(sed -n 's/^[[:space:]]*package[[:space:]]\\{1,\\}\\([A-Za-z0-9_.]*\\)[[:space:]]*;.*/\\1./p' "$1" | head -n 1)
      exec java -Xmx128m -XX:TieredStopAtLevel=1 -cp /tmp/classes "$package$(basename "$1" .java)"
    `,
    startupMs: 8000,
  },
};
