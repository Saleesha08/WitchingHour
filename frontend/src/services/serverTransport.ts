import { HubConnectionBuilder, LogLevel } from '@microsoft/signalr';
import type { HubConnection } from '@microsoft/signalr';
import { API_BASE_URL } from '../config/gameConfig';
import { GameError } from '../types/game';
import type { Bet, GameEvent, GameMode, GameSnapshot, PlaceBetRequest, RoundResult } from '../types/game';
import { centsToCredits, creditsToCents } from '../utils/money';
import { gameApi } from './apiClient';
import type { WireBet, WireRound } from './apiClient';
import type { GameTransport, TransportListeners } from './transport';
import { localStore } from './safeStorage';

const TOKEN_KEY = 'wh.demoSession.v1';
const HISTORY_LIMIT = 200;
const RETRY_MS = 5000;

export function mapBet(wire: WireBet): Bet {
  return {
    betId: wire.betId,
    roundId: wire.roundId,
    slot: 0, // The Witching Hour backend takes one bet per player per round.
    playerTag: wire.playerTag,
    isSample: false,
    stake: creditsToCents(wire.stake),
    autoCashOut: wire.autoCashOut,
    cashOutMultiplier: wire.cashOutMultiplier,
    payout: wire.payout === null ? null : creditsToCents(wire.payout),
    status: wire.status,
    settled: wire.settled,
    placedAt: Date.parse(wire.placedAt),
  };
}

function mapRound(wire: WireRound): RoundResult {
  return { roundId: wire.roundId, crashPoint: wire.crashPoint, crashedAt: Date.parse(wire.crashedAt) };
}

/** Everything here is a view of server state: no outcome or balance is computed in this file. */
export class ServerTransport implements GameTransport {
  readonly mode: GameMode = 'server';
  private hub?: HubConnection;
  private listeners?: TransportListeners;
  private token: string | null = localStore.getItem(TOKEN_KEY);
  private buffered: GameEvent[] | null = null;
  private stopped = false;
  private retryTimer?: ReturnType<typeof setTimeout>;

  async connect(listeners: TransportListeners): Promise<void> {
    this.listeners = listeners;
    this.stopped = false;
    listeners.onConnection('connecting');
    try {
      await this.ensureSession();
      await this.startHub();
      await this.resync();
      listeners.onConnection('online');
    } catch (error) {
      listeners.onConnection('offline');
      this.scheduleRetry();
      if (!(error instanceof GameError)) console.error('Failed to connect to game server', error);
    }
  }

  disconnect(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    const hub = this.hub;
    this.hub = undefined;
    void hub?.stop();
  }

  async placeBet(request: PlaceBetRequest) {
    const result = await gameApi.placeBet(this.requireToken(), {
      roundId: request.roundId,
      amount: centsToCredits(request.amount),
      autoCashOut: request.autoCashOut,
      clientRequestId: request.clientRequestId,
    });
    return { bet: mapBet(result.bet), balance: creditsToCents(result.balance) };
  }

  async cashOut(betId: string) {
    const result = await gameApi.cashOut(this.requireToken(), betId);
    return { bet: mapBet(result.bet), balance: creditsToCents(result.balance) };
  }

  /**
   * Events that arrive while the snapshot is in flight are replayed on top of it, in order.
   * Sessions live in server memory for now, so after a server restart our token is unknown: start
   * a new session and reconnect the hub, because the private balance group is tied to the token.
   */
  async resync(): Promise<void> {
    this.buffered = [];
    try {
      const snapshot = await this.fetchSnapshot();
      this.listeners?.onSnapshot(snapshot);
      const pending = this.buffered ?? [];
      this.buffered = null;
      for (const event of pending) this.listeners?.onEvent(event);
    } catch (error) {
      this.buffered = null;
      if (!(error instanceof GameError) || error.code !== 'UNAUTHORIZED') throw error;
      await this.createSession();
      await this.startHub();
      await this.resync();
    }
  }

  /** A demo top-up is a new session: balances can only ever change on the server. */
  async resetDemoBalance(): Promise<void> {
    await this.createSession();
    await this.startHub();
    await this.resync();
  }

  private async startHub(): Promise<void> {
    const previous = this.hub;
    const hub = this.buildHub();
    this.hub = hub;
    await previous?.stop();
    await hub.start();
  }

  private async fetchSnapshot(): Promise<GameSnapshot> {
    const [state, history, topPayouts, myBets] = await Promise.all([
      gameApi.getState(this.token),
      gameApi.getHistory(HISTORY_LIMIT),
      gameApi.getTopPayouts(),
      this.token ? gameApi.getMyBets(this.token) : Promise.resolve<WireBet[]>([]),
    ]);
    return {
      roundId: state.roundId,
      phase: state.phase,
      phaseRemainingMs: state.phaseRemainingMs,
      bettingOpen: state.bettingOpen,
      elapsedMs: state.elapsedMs,
      multiplier: state.multiplier,
      growthRate: state.growthRate,
      crashPoint: state.crashPoint,
      bets: state.bets.map(mapBet),
      history: history.map(mapRound),
      myBets: myBets.map(mapBet),
      topPayouts: topPayouts.map(mapBet),
      limits: {
        minBet: creditsToCents(state.limits.minBet),
        maxBet: creditsToCents(state.limits.maxBet),
        minAutoCashOut: state.limits.minAutoCashOut,
        maxAutoCashOut: state.limits.maxAutoCashOut,
      },
      player: state.player
        ? { playerTag: state.player.playerTag, balance: creditsToCents(state.player.balance) }
        : null,
      betSlots: 1,
    };
  }

  /** The server forgets demo sessions on restart, so a stored token may be stale. */
  private async ensureSession(): Promise<void> {
    if (this.token) {
      const state = await gameApi.getState(this.token);
      if (state.player) return;
    }
    await this.createSession();
  }

  private async createSession(): Promise<void> {
    const session = await gameApi.createDemoSession();
    this.token = session.sessionToken;
    localStore.setItem(TOKEN_KEY, session.sessionToken);
  }

  private buildHub(): HubConnection {
    const hub = new HubConnectionBuilder()
      .withUrl(`${API_BASE_URL}/hubs/game`, { accessTokenFactory: () => this.token ?? '' })
      .withAutomaticReconnect([0, 1000, 2000, 5000, 10000])
      .configureLogging(LogLevel.Warning)
      .build();

    const forward = (event: GameEvent) => {
      if (this.buffered) this.buffered.push(event);
      else this.listeners?.onEvent(event);
    };
    const onRound = (name: GameEvent['type']) =>
      hub.on(name, (payload: object) => forward({ type: name, ...payload } as GameEvent));
    const onBet = (name: 'BetAccepted' | 'CashOutAccepted' | 'BetSettled') =>
      hub.on(name, (payload: { bet: WireBet }) => forward({ type: name, bet: mapBet(payload.bet) }));

    onRound('RoundStarting');
    onRound('BettingOpened');
    onRound('BettingClosed');
    onRound('RoundStarted');
    onRound('MultiplierUpdated');
    onRound('RoundSettled');
    hub.on('RoundCrashed', (payload: { roundId: number; crashPoint: number; elapsedMs: number; crashedAt: string }) =>
      forward({ type: 'RoundCrashed', ...payload, crashedAt: Date.parse(payload.crashedAt) }),
    );
    onBet('BetAccepted');
    onBet('CashOutAccepted');
    onBet('BetSettled');
    hub.on('BalanceUpdated', (payload: { balance: number }) =>
      forward({ type: 'BalanceUpdated', balance: creditsToCents(payload.balance) }),
    );

    hub.onreconnecting(() => this.listeners?.onConnection('reconnecting'));
    hub.onreconnected(() => {
      void this.resync()
        .then(() => this.listeners?.onConnection('online'))
        .catch(() => {
          this.listeners?.onConnection('offline');
          this.scheduleRetry();
        });
    });
    hub.onclose(() => {
      if (this.stopped || this.hub !== hub) return;
      this.listeners?.onConnection('offline');
      this.scheduleRetry();
    });
    return hub;
  }

  private scheduleRetry(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      if (this.stopped || !this.listeners) return;
      void this.connect(this.listeners);
    }, RETRY_MS);
  }

  private requireToken(): string {
    if (!this.token) throw new GameError('UNAUTHORIZED', 'No demo session yet. Please wait a moment.');
    return this.token;
  }
}
