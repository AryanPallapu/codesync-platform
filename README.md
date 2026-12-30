# CodeSync

[![CI](https://github.com/AryanPallapu/codesync-platform/actions/workflows/ci.yml/badge.svg)](https://github.com/AryanPallapu/codesync-platform/actions/workflows/ci.yml)

A collaborative code editor. Several people edit the same files at once, see each other's cursors, and run Python, JavaScript and Java in isolated containers whose output everyone sees.

**[Try the live demo](https://codesync-hbes.onrender.com)** as a guest, and open the invitation link in a private window to be two people at once. It runs on a free server, so the first visit can take a minute, and running code is turned off there. This recording shows it on:

![Two people editing the same file, then running it](docs/images/demo.gif)

- **Editing together**: conflict-free with Yjs, across any number of server instances, and it keeps working while you are offline
- **Presence**: named cursors and selections, who is here, and who is in which file
- **Projects**: files and folders, version history with diffs and restore, import from GitHub and push back
- **Access**: owners, editors and viewers, enforced on the server, with expiring invitation links
- **Running code**: queued, with time, memory, process, disk and output limits, and no network

<details>
<summary>More screenshots</summary>

![Light theme](docs/images/workspace-light.png)
![Dark theme](docs/images/workspace-dark.png)
![Version history](docs/images/history.png)
![Sign-in page](docs/images/sign-in.png)
<img src="docs/images/phone.png" alt="On a phone" width="300">

</details>

## Architecture

```mermaid
flowchart LR
  B1[Browser<br/>Next.js, Monaco, Yjs] -->|HTTPS and WebSocket| G[Caddy gateway]
  B2[Browser] --> G
  G --> W[Next.js]
  G --> S1[Server 1<br/>Fastify, ws, Yjs]
  G --> S2[Server 2]
  S1 <-->|edits and presence| R[(Redis<br/>pub/sub, BullMQ)]
  S2 <--> R
  S1 --> P[(PostgreSQL)]
  S2 --> P
  R -->|jobs| K[Worker]
  K -->|results| R
  K --> P
  K -->|one per run| C[Locked-down container]
```

How an edit travels, and why no instance can lose another's work:

```mermaid
sequenceDiagram
  participant A as Ada
  participant S1 as Server 1
  participant R as Redis
  participant S2 as Server 2
  participant L as Lin
  A->>S1: Yjs update
  S1->>S1: check role, apply
  S1->>R: relay
  R->>S2: relay
  S2->>L: Yjs update
  Note over S1: 1 s after typing stops, 5 s at most
  S1->>S1: lock row, merge with stored state, save
```

| Path              | Contents                                                                 |
| ----------------- | ------------------------------------------------------------------------ |
| `apps/web`        | Next.js app; `lib/monaco-binding.ts` joins Monaco to Yjs                 |
| `apps/server`     | HTTP API, rooms (`collab/`), accounts, projects, runs, GitHub            |
| `apps/worker`     | Takes jobs from the queue and runs them in containers                    |
| `packages/client` | Room connection with retry, used by the app, the tests and the load test |
| `packages/shared` | Contracts and validation used on both sides                              |

TypeScript throughout: Next.js, React, Tailwind CSS, Monaco, Yjs, Fastify, Drizzle, PostgreSQL, Redis, BullMQ, Docker, Vitest, Playwright, GitHub Actions.

## Run it

You need Docker.

```bash
cp .env.example .env      # then change the two passwords
docker compose up --build --wait
docker compose exec server node dist/db/seed.js
```

Open <http://localhost:8080> and sign in as `ada@example.com` (owner), `lin@example.com` (editor) or `sam@example.com` (viewer) with the `SEED_PASSWORD` from `.env`. For two people at once, use a second browser or a private window.

API documentation: <http://localhost:8080/api/docs>. To run more servers: `docker compose up --wait --scale server=3`.

### Host the demo

The last stage of `deploy/Dockerfile` puts everything except the worker in one container that fits a free 512 MB server. Visitors can enter as guests, running code is turned off, and every restart begins with an empty database. On [Render](https://render.com), choose New, then Blueprint, and pick this repository; `render.yaml` does the rest.

### Develop

Node 22, with PostgreSQL and Redis running:

```bash
npm install
export DATABASE_URL=postgresql://... REDIS_URL=redis://localhost:6379 WEB_ORIGIN=http://localhost:3000
npm run db:migrate
npm run dev               # http://localhost:3000
```

## Benchmarks

Measured through the gateway on two cores of an Intel Xeon at 2.10 GHz. The load generator, database, Redis and sandboxes ran on the same machine, and there was no network in between, so real users add their own round trip. Full output: [`reports/benchmark.json`](reports/benchmark.json).

**Synchronisation.** Rooms of five, in each of which one person types four characters a second. The time is from a keystroke to its arrival in a collaborator's document, on one server instance.

| Users connected | Edits/s | Deliveries/s | Delivered | p50     | p95      | p99      |
| --------------- | ------- | ------------ | --------- | ------- | -------- | -------- |
| 100             | 80      | 320          | 100%      | 1.4 ms  | 2.2 ms   | 3.8 ms   |
| 500             | 400     | 1,598        | 100%      | 1.4 ms  | 3.7 ms   | 6.9 ms   |
| 1,000           | 798     | 3,194        | 100%      | 2.3 ms  | 10.3 ms  | 17.5 ms  |
| **1,500**       | 1,189   | 4,758        | 100%      | 6.8 ms  | 45.7 ms  | 113.6 ms |
| 2,000           | 1,565   | 6,259        | 100%      | 22.9 ms | 87.8 ms  | 132.3 ms |
| 3,000           | 2,173   | 8,701        | 100%      | 94.8 ms | 390.0 ms | 619.6 ms |

The target was a p95 of at most 100 ms. 1,500 users meet it comfortably. 2,000 is the edge: an earlier run measured 101 ms there.

**Running a program**, from pressing Run to everyone seeing the result, including a new container each time:

|                        | p50    | p95    |
| ---------------------- | ------ | ------ |
| Python                 | 272 ms | 340 ms |
| JavaScript             | 300 ms | 358 ms |
| Java, with compilation | 875 ms | 958 ms |

**API**, `GET /projects/:id`, with session and role checks: p50 4.9 ms and p95 8.4 ms with one client; p50 24.9 ms, p95 44.3 ms and 370 requests/s with ten.

To repeat it, raise `REQUESTS_PER_MINUTE`, `RUNS_PER_MINUTE` and `AUTH_ATTEMPTS_PER_MINUTE` in `.env`, start the stack, and run `npm run bench`.

## Security

**Running untrusted code.** Each run gets a new container that is always deleted, with:

| Limit             | Setting                                                                 |
| ----------------- | ----------------------------------------------------------------------- |
| Network           | none                                                                    |
| Time              | 10 s, plus a language's start-up allowance                              |
| Memory            | 256 MB, no swap                                                         |
| CPU and processes | 1 core, 64 processes                                                    |
| Disk              | read-only system; 16 MB for the project and 64 MB for `/tmp`, in memory |
| Output            | first 64 KB of each stream                                              |
| Privileges        | user `nobody`, all capabilities dropped, no privilege escalation        |

No host folder is mounted. The project travels in through standard input. The tests run a fork bomb, a memory hog, an endless loop, a disk filler and network access, and check that each is contained.

Containers share the host's kernel, so this stops misbehaving programs but not a kernel exploit. The worker also controls the Docker socket, which amounts to control of its host. Before opening this to strangers, run the worker on a machine of its own and set `SANDBOX_RUNTIME=runsc` to use [gVisor](https://gvisor.dev).

**Everything else**

- Passwords are hashed with Argon2id. Sessions are random tokens in `HttpOnly` cookies, stored hashed and revoked on sign-out.
- Roles are checked on every request and on every edit received over a socket. Changing a role or removing somebody reconnects or closes their sockets on every instance.
- The origin is checked on every change and every socket. Presence cannot be faked: the server drops cursors that claim to be somebody else.
- Sign-in, API and run limits are shared through Redis. Forwarded client addresses are only believed from the configured number of proxies. Trusting all of them let a forged header bypass the sign-in limit, which a test caught.
- GitHub tokens are used for one request and never stored or logged.

## Decisions worth explaining

**CRDT instead of operational transformation.** Yjs updates can be applied in any order and more than once with the same result. That is what lets instances exchange them over plain Redis pub/sub, merge on save, and accept offline edits, without a central sequencer.

**One document per project.** All files share a socket, so switching files is instant and presence covers the whole project. The price is loading every file on opening, which is why projects are capped at 100 files.

**Text lives in the document, paths live in PostgreSQL.** A CRDT cannot enforce that paths are unique, but a database constraint can. File changes go through the API and are announced to the room.

**A Monaco binding of our own.** It is 200 lines, avoids bundling a second copy of Monaco, and makes undo revert only your own changes.

**Opening a room asks other instances first.** Pub/sub does not store messages, so a server that opens a room could miss edits that another has not saved. It sends its state vector and waits, up to half a second, for what it lacks.

## Tests

112 unit and integration tests and 8 end-to-end tests. Statement coverage from the first group is 77%: above 87% in each area of the server's logic, and 6% in the web app's `lib`, which the browser tests exercise instead without being counted.

- **Server**: real sockets against two instances sharing PostgreSQL and Redis, covering convergence, offline edits, roles, revocation and impersonation
- **Worker**: real containers, including hostile programs
- **End to end**: Playwright with several browsers against the whole stack; CI runs two server replicas

```bash
TEST_DATABASE_URL=postgresql://... TEST_REDIS_URL=redis://localhost:6379/1 npm run test:coverage
npm run test:e2e          # needs the stack running
```

GitHub import and push are tested against a local stand-in for GitHub's API.

## Limitations

- Results are shown when a program ends, not while it runs, and programs cannot use third-party packages.
- If a server dies, up to 5 seconds of edits exist only in browsers. They are sent again on reconnect, unless every tab was closed as well.
- Yjs keeps a trace of deleted text, so documents grow. A project stops accepting edits at 8 MB.
- Images and other binary files are not supported.
- No email, so there is no address verification or password reset.
- The hosted demo cannot run code, because that needs a Docker host of its own.

## Roadmap

- Live output and interactive input
- gVisor by default, and a separate worker host
- Comments anchored to code
- A GitHub App instead of access tokens, with pull requests
- Password reset and single sign-on

## Background

I worked on full-stack development as an intern at CodeSwap Solutions Pvt. Ltd. from June to August 2023. This is a separate portfolio project related to that experience, started in December 2026. It contains no code or data from the internship.

## License

[MIT](LICENSE)
