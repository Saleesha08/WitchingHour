# WITCHING HOUR

A dark-fantasy crash game. A witch climbs on her broom while the multiplier rises; cash out before she crashes.

The game plays on the **Game Engine API** (`APIGames/GameEngineAPI`) as the `LiveCrash` game `witching-hour`. That API owns every round, crash point, bet and balance, and money moves through its wallet layer. The older Witching Hour backend in `backend/` and a browser-only demo are still available for development.

## Prerequisites

- Node.js 22.12 or later
- .NET SDK 9.0

## Run it

### Option A: on the Game Engine API (the default)

Use two terminals.

```powershell
# Terminal 1: the API listens on http://localhost:5003
cd ..\APIGames\GameEngineAPI
dotnet run --no-launch-profile --environment Development
```

```powershell
# Terminal 2
cd frontend
npm install
npm run dev
```

Open the URL Vite prints. Vite proxies `/api` and `/livecrashhub` to the API; set `WH_ENGINE_URL` before starting Vite to use another address.

- **Player session.** The lobby opens the game as `<LaunchUrl>?token=<jwt>`. The game keeps that token for the browser tab and removes it from the address bar. Without one, it asks `GET /api/dev-token?gameId=witching-hour` for a demo player, which only exists in Development and Staging.
- **Demo players** have an in-memory ZAR balance, and the header says **Demo** next to the currency. Lobby players see their real wallet balance and currency, and the reset-balance setting is hidden.
- **Game settings** (limits, timings, house edge) are in the `witching-hour` entry of the API's `appsettings.json`. Once the game is in the database, change them in the Game Back Office instead.

### Option B: frontend only (no backend needed)

Rounds run in the browser.

```powershell
cd frontend
npm run dev:demo
```

### Option C: frontend and the Witching Hour backend

The server owns every round. Use two terminals.

```powershell
# Terminal 1
cd backend
dotnet run --project src/WitchingHour.Api
```

```powershell
# Terminal 2
cd frontend
npm install
npm run dev:server
```

The API listens on http://localhost:5080, and the Vite dev server proxies `/api` and `/hubs` to it. To use a different backend address, set `WH_BACKEND_URL` before starting Vite.

### Tests

```powershell
cd frontend
npm test            # engine, reducer, button states, validation, money
npm run typecheck

cd ../backend
dotnet test         # engine, settlement, duplicates, HTTP and SignalR integration
```

### Production build

```powershell
cd frontend
npm run build       # outputs to frontend/dist, and expects the backend
```

`npm run build` targets the Game Engine API. Set `VITE_API_BASE_URL` in `.env.production` to the API's address if the game is served from another origin. The API allows the game's `LaunchUrl` origin through CORS automatically.

## Replacing the placeholder art

All artwork in `frontend/public/assets` is supplied, apart from `witch.png`, which is one transparent frame captured from the supplied witch video. It is shown in Safari and iOS browsers, which can't reliably play transparent WebM, and if the video fails to load.

The logo hangs from the header over the left column on desktop, and on smaller screens is cropped to its wordmark with CSS; the file itself is unchanged.

The background music is `geoffharvey-spellcraft-142264.mp3`, set under `music`. It loops, follows the sound and music settings, and is only downloaded once a player turns sound on. `loopStartS` and `loopEndS` skip the silence at each end of the file, so a new track needs its own values. `MUSIC_LEVEL` in `frontend/src/audio/soundEngine.ts` sets how loud it is compared with the sound effects.

To replace any of it, change the file names in [`frontend/src/config/assets.ts`](frontend/src/config/assets.ts). For a new witch, also set `aspect` (width / height), `fps` (the video's frame rate), `anchor` (the point that rides the trajectory), `tail` (where the particles leave the broom) and `pitchDeg` (how steeply the artwork already climbs). The video is held on one frame when reduced motion or low animation quality is on.

The take-off comes from `witch_jump_then_fly_transparent.webm`, set under `witch.jump`. She holds its first frame at the start of the countdown and plays it once with 5 seconds of betting left (`JUMP_LEAD_MS` in `SceneRenderer.ts`), staying in place. The flying loop takes over at `endS`, and she only moves along her path once the round starts. That file's jump section is squashed compared with the loop and has a hard cut at 4.05s, so `stretch` corrects its proportions in code. A re-exported file would need new values here, or none.

The crash uses `witch_falling_loop_transparent.webm`, set as `witch.fallVideo`. She flails in place in that file, so `SceneRenderer.ts` levels her out and drops her off the bottom of the scene over `FILMED_FALL_DURATION_S`. If the video isn't available, she tumbles and fades instead.

## Testing specific outcomes

The Game Engine API draws every crash point from its own provably fair RNG, so outcomes can't be set there. Use the local demo or the Witching Hour backend instead.

**Local mode:**

- URL: `?crash=1.5,2,10` plays those crash points in order, and `?seed=42` makes everything after them reproducible.
- In the game: Settings > Demo > Test crash points queues outcomes for upcoming rounds.

**Server mode (Development environment only):**

```powershell
$env:Game__ScriptedCrashPoints__0 = "1.5"
$env:Game__ScriptedCrashPoints__1 = "3"
dotnet run --project src/WitchingHour.Api
```

`Game__Seed` gives a reproducible random sequence instead. The app refuses to start with either setting outside Development.

## How it fits together

```
frontend/src
  components/   layout, scene, betting, history, table, dialogs
  scene/        SceneRenderer (canvas, witch transforms), particles, trajectory
  engine/       Local demo engine, state machine, crash source
  state/        Zustand stores, pure event reducer, flight clock, effects bus
  services/     GameTransport interface: Game Engine API (LiveCrash hub), local and Witching Hour backend versions
  audio/        Synthesised sound effects and the background music player
  hooks/ utils/ types/ config/ styles/

backend/src
  WitchingHour.Core   Domain, GameEngine, state machine, crash maths, repository interfaces
  WitchingHour.Api    Controllers, SignalR hub, game loop, auth, DTOs, validation, in-memory data
backend/tests/WitchingHour.Tests
```

The main design decisions:

- **One transport interface.** The UI talks to `GameTransport` and receives the same events in both modes, so it cannot tell which engine is behind it.
- **The engine decides everything.** Crash point, timing, accepted cash-outs and balances all live in the engine. The crash point is only sent once the round has crashed.
- **A request is judged at its true time.** Every engine call first advances to the current time, so a cash-out that arrives after the crash is rejected even if the game loop has not ticked yet.
- **No React during flight.** The scene and live payout read a clock on each animation frame and write directly to the canvas and DOM. Server updates arrive at 5Hz, and the client interpolates between them.
- **Fixed-precision money.** The client uses integer cents, the server uses `decimal`, and payouts round down to a whole cent.

### Game rules worth knowing

- Multiplier: `m(t) = e^(0.12 * t)`, with `t` in seconds, so 2x takes about 5.8s and 10x about 19s.
- Crash distribution: `P(crash >= x) = 0.97 / x`, capped at 1000x. About 3% of rounds end instantly at 1.00x.
- On the Game Engine API, an auto cash-out set to exactly the crash point wins. The local demo and the Witching Hour backend treat it as a loss.
- Auto cash-out runs in the engine rather than the browser, so it pays exactly the target and works even if the player's connection drops.
- One bet per player per round.

## API

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/api/game/state` | Optional | Current round, plus the player's details if a token is sent |
| GET | `/api/game/history?limit=` | | Finished rounds |
| GET | `/api/game/rounds/{roundId}` | | One finished round and its bets |
| POST | `/api/game/demo-session` | | New session and token |
| POST | `/api/game/bets` | Bearer | `{ amount, autoCashOut, clientRequestId, roundId }` |
| POST | `/api/game/bets/{betId}/cashout` | Bearer | Idempotent cash-out |
| GET | `/api/game/bets/mine` | Bearer | The player's settled bets |
| GET | `/api/game/bets/top` | | Highest verified payouts |
| GET | `/health` | | Liveness check |

Errors are `ProblemDetails` with a `code` such as `BETTING_CLOSED`, `DUPLICATE_BET` or `ROUND_CRASHED`. Repeating a `clientRequestId` returns the original bet without charging again.

**SignalR hub `/hubs/game`** broadcasts `RoundStarting`, `BettingOpened`, `BettingClosed`, `RoundStarted`, `MultiplierUpdated`, `RoundCrashed`, `BetAccepted`, `CashOutAccepted` and `BetSettled`. Two messages were added to the proposed contract: `RoundSettled` drives the SETTLED state, and `BalanceUpdated` goes privately to the player it belongs to.

Game settings are under `Game` in [`appsettings.json`](backend/src/WitchingHour.Api/appsettings.json).

## Not built yet

**The database was left out on purpose.** Sessions, balances and history are held in memory, so **restarting the backend resets them**; connected players automatically get a new session with a fresh balance. To add SQL Server, implement `ISessionRepository` and `IGameRecordRepository` from `WitchingHour.Core` and change their two registrations in `Program.cs`. Balances will also need a ledger and transactional updates at that point, because they are currently protected only by the engine's in-process lock. That lock also means the API must run as a single instance for now.

## Before any real-money use

This project is not ready for real money, and these are not small gaps:

- A reviewed game mathematics model, with independent testing of the randomness and fairness. The crash formula here is unaudited.
- Applicable gambling licences and regulatory compliance.
- Real player identity in place of anonymous demo tokens, plus a persistent wallet ledger.
- Durable audit records. `AUDIT` entries currently only go to the application log.
