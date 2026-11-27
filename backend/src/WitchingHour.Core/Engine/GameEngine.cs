using Microsoft.Extensions.Logging;
using WitchingHour.Core.Abstractions;
using WitchingHour.Core.Domain;

namespace WitchingHour.Core.Engine;

public enum GameErrorCode
{
    BettingClosed,
    InvalidAmount,
    InvalidAutoCashOut,
    InsufficientBalance,
    DuplicateBet,
    RoundMismatch,
    BetNotFound,
    RoundCrashed,
    RoundNotRunning,
    SessionNotFound,
}

public sealed record BetResult(BetView? Bet, decimal Balance, GameErrorCode? Error, string? Message)
{
    public bool Succeeded => Error is null;
    public static BetResult Ok(BetView bet, decimal balance) => new(bet, balance, null, null);
    public static BetResult Fail(GameErrorCode error, string message) => new(null, 0, error, message);
}

/// <summary>
/// The single authority for a game: round timing, crash points, accepted bets, cash-outs, balances
/// and settlement. One lock guards all of it, which is what makes each financial change atomic
/// while state lives in memory. Every entry point first advances to the current time, so a request
/// is always judged against the true state, even if the game loop has not ticked yet.
/// </summary>
public sealed class GameEngine
{
    private const decimal CrashClampStep = 0.01m;

    private readonly object _gate = new();
    private readonly GameOptions _options;
    private readonly ICrashPointProvider _crashPoints;
    private readonly ISessionRepository _sessions;
    private readonly IGameRecordRepository _records;
    private readonly IGameEventSink _events;
    private readonly TimeProvider _time;
    private readonly ILogger<GameEngine> _logger;
    private readonly GameLimits _limits;

    private readonly List<PlayerBet> _bets = [];
    private long _roundId;
    private RoundPhase _phase = RoundPhase.Waiting;
    private decimal _crashPoint;
    private bool _bettingOpen;
    private DateTimeOffset _phaseEndsAt;
    private DateTimeOffset _startedAt;
    private DateTimeOffset _crashAt;
    private DateTimeOffset _crashedAt;
    private DateTimeOffset _lastBroadcast;

    public GameEngine(
        GameOptions options,
        ICrashPointProvider crashPoints,
        ISessionRepository sessions,
        IGameRecordRepository records,
        IGameEventSink events,
        TimeProvider time,
        ILogger<GameEngine> logger)
    {
        _options = options;
        _crashPoints = crashPoints;
        _sessions = sessions;
        _records = records;
        _events = events;
        _time = time;
        _logger = logger;
        _limits = new GameLimits(options.MinBet, options.MaxBet, options.MinAutoCashOut, options.MaxAutoCashOut);

        // Time based, so ids keep increasing across restarts while state is in memory.
        _roundId = _time.GetUtcNow().ToUnixTimeSeconds() / 10;
        lock (_gate)
        {
            BeginRound(_time.GetUtcNow());
        }
    }

    public void Tick()
    {
        lock (_gate)
        {
            Advance(_time.GetUtcNow());
        }
    }

    public BetResult PlaceBet(Guid sessionId, decimal amount, decimal? autoCashOut, string clientRequestId, long? roundId)
    {
        lock (_gate)
        {
            var now = _time.GetUtcNow();
            Advance(now);

            var session = _sessions.FindById(sessionId);
            if (session is null) return BetResult.Fail(GameErrorCode.SessionNotFound, "Demo session not found.");

            // A retried request gets its original answer, without charging the stake again.
            var replay = _bets.Find(bet => bet.SessionId == sessionId && bet.ClientRequestId == clientRequestId);
            if (replay is not null) return BetResult.Ok(replay.ToView(), session.Balance);

            if (roundId is not null && roundId != _roundId) return BetResult.Fail(GameErrorCode.RoundMismatch, "That round has already finished.");
            if (_phase != RoundPhase.Countdown || !_bettingOpen) return BetResult.Fail(GameErrorCode.BettingClosed, "Betting is closed for this round.");
            if (_bets.Exists(bet => bet.SessionId == sessionId)) return BetResult.Fail(GameErrorCode.DuplicateBet, "You already have a bet on this round.");
            if (amount < _limits.MinBet || amount > _limits.MaxBet) return BetResult.Fail(GameErrorCode.InvalidAmount, $"Bets must be between {_limits.MinBet:0.00} and {_limits.MaxBet:0.00}.");
            if (decimal.Round(amount, 2) != amount) return BetResult.Fail(GameErrorCode.InvalidAmount, "Bets can have at most 2 decimal places.");
            if (autoCashOut is { } auto && (auto < _limits.MinAutoCashOut || auto > _limits.MaxAutoCashOut || decimal.Round(auto, 2) != auto))
            {
                return BetResult.Fail(GameErrorCode.InvalidAutoCashOut, $"Auto cash-out must be between {_limits.MinAutoCashOut:0.00}x and {_limits.MaxAutoCashOut:0.00}x, with at most 2 decimal places.");
            }
            if (amount > session.Balance) return BetResult.Fail(GameErrorCode.InsufficientBalance, "Not enough credits for that bet.");

            session.Balance -= amount;
            var placed = new PlayerBet
            {
                BetId = Guid.NewGuid(),
                RoundId = _roundId,
                SessionId = sessionId,
                PlayerTag = session.PlayerTag,
                ClientRequestId = clientRequestId,
                Stake = amount,
                AutoCashOut = autoCashOut,
                PlacedAt = now,
            };
            _bets.Add(placed);

            _logger.LogInformation("AUDIT BetAccepted bet={BetId} round={RoundId} player={PlayerTag} stake={Stake} auto={Auto}", placed.BetId, _roundId, session.PlayerTag, amount, autoCashOut);
            _events.Publish(new BetAccepted(placed.ToView()));
            _events.Publish(new BalanceUpdated(sessionId, session.Balance));
            return BetResult.Ok(placed.ToView(), session.Balance);
        }
    }

    public BetResult CashOut(Guid sessionId, Guid betId)
    {
        lock (_gate)
        {
            var now = _time.GetUtcNow();
            Advance(now);

            var session = _sessions.FindById(sessionId);
            if (session is null) return BetResult.Fail(GameErrorCode.SessionNotFound, "Demo session not found.");

            var bet = _bets.Find(candidate => candidate.BetId == betId && candidate.SessionId == sessionId);
            if (bet is null)
            {
                // A round that has moved on means this bet was settled. Say so if it was a win.
                var settled = _records.GetPlayerBets(sessionId, int.MaxValue).FirstOrDefault(past => past.BetId == betId);
                return settled switch
                {
                    { Status: BetStatus.CashedOut } => BetResult.Ok(settled, session.Balance),
                    { Status: BetStatus.Lost } => BetResult.Fail(GameErrorCode.RoundCrashed, "The witch crashed before your cash-out arrived."),
                    _ => BetResult.Fail(GameErrorCode.BetNotFound, "No accepted bet to cash out."),
                };
            }

            if (bet.Status == BetStatus.CashedOut) return BetResult.Ok(bet.ToView(), session.Balance);
            if (bet.Status == BetStatus.Lost || _phase is RoundPhase.Crashed or RoundPhase.Settled)
            {
                _logger.LogInformation("AUDIT CashOutRejected bet={BetId} round={RoundId} reason=crashed", betId, _roundId);
                return BetResult.Fail(GameErrorCode.RoundCrashed, "The witch crashed before your cash-out arrived.");
            }
            if (_phase != RoundPhase.Running) return BetResult.Fail(GameErrorCode.RoundNotRunning, "The round has not started yet.");

            var multiplier = CrashMath.FloorTwoPlaces(CrashMath.MultiplierAt(now - _startedAt, _options.GrowthRate));
            ApplyCashOut(bet, session, ClampBelowCrash(multiplier));
            return BetResult.Ok(bet.ToView(), session.Balance);
        }
    }

    /// <summary>Never includes the crash point of a round that has not crashed yet.</summary>
    public GameStateSnapshot GetState()
    {
        lock (_gate)
        {
            var now = _time.GetUtcNow();
            Advance(now);
            var running = _phase == RoundPhase.Running;
            var elapsed = running ? now - _startedAt : TimeSpan.Zero;
            var revealed = _phase is RoundPhase.Crashed or RoundPhase.Settled;
            return new GameStateSnapshot(
                _roundId,
                _phase,
                running ? 0 : Math.Max(0, (long)(_phaseEndsAt - now).TotalMilliseconds),
                _bettingOpen,
                revealed ? (long)(_crashedAt - _startedAt).TotalMilliseconds : (long)elapsed.TotalMilliseconds,
                revealed ? _crashPoint : CrashMath.FloorTwoPlaces(CrashMath.MultiplierAt(elapsed, _options.GrowthRate)),
                _options.GrowthRate,
                revealed ? _crashPoint : null,
                now,
                _bets.ConvertAll(bet => bet.ToView()),
                _limits);
        }
    }

    public decimal? GetBalance(Guid sessionId)
    {
        lock (_gate)
        {
            return _sessions.FindById(sessionId)?.Balance;
        }
    }

    /// <summary>
    /// Each phase starts from the time it was noticed, so a stalled process moves on rather than
    /// replaying rounds. The loop only repeats within a tick for phases that end at once, such as a
    /// round whose crash point is 1.00.
    /// </summary>
    private void Advance(DateTimeOffset now)
    {
        while (true)
        {
            switch (_phase)
            {
                case RoundPhase.Waiting:
                    if (now < _phaseEndsAt) return;
                    OpenBetting(now);
                    break;

                case RoundPhase.Countdown:
                    if (now < _phaseEndsAt) return;
                    StartRunning(now);
                    break;

                case RoundPhase.Running:
                    ProcessAutoCashOuts(now < _crashAt ? now : _crashAt);
                    if (now < _crashAt)
                    {
                        BroadcastMultiplier(now);
                        return;
                    }
                    Crash(now);
                    break;

                case RoundPhase.Crashed:
                    if (now < _phaseEndsAt) return;
                    Settle(now);
                    break;

                case RoundPhase.Settled:
                    if (now < _phaseEndsAt) return;
                    MoveTo(RoundPhase.Waiting);
                    BeginRound(now);
                    break;

                default:
                    throw new InvalidOperationException($"Unknown phase {_phase}.");
            }
        }
    }

    private void BeginRound(DateTimeOffset now)
    {
        _roundId++;
        _bets.Clear();
        _bettingOpen = false;
        _crashPoint = _crashPoints.Next();
        _phaseEndsAt = now.AddMilliseconds(_options.WaitingMs);
        _logger.LogDebug("Round {RoundId} prepared", _roundId);
        _events.Publish(new RoundStarting(_roundId, _options.WaitingMs));
    }

    private void OpenBetting(DateTimeOffset now)
    {
        MoveTo(RoundPhase.Countdown);
        _bettingOpen = true;
        _phaseEndsAt = now.AddMilliseconds(_options.CountdownMs);
        _events.Publish(new BettingOpened(_roundId, _options.CountdownMs, _phaseEndsAt));
    }

    private void StartRunning(DateTimeOffset now)
    {
        _bettingOpen = false;
        _events.Publish(new BettingClosed(_roundId));
        MoveTo(RoundPhase.Running);
        _startedAt = now;
        _crashAt = now + CrashMath.TimeToReach(_crashPoint, _options.GrowthRate);
        _lastBroadcast = now;
        _events.Publish(new RoundStarted(_roundId, _options.GrowthRate, 0, now));
    }

    private void ProcessAutoCashOuts(DateTimeOffset effectiveNow)
    {
        var current = (decimal)CrashMath.MultiplierAt(effectiveNow - _startedAt, _options.GrowthRate) + 0.0000001m;
        foreach (var bet in _bets)
        {
            // A tie with the crash point loses: the cash-out has to land strictly before the crash.
            if (bet.Status != BetStatus.Accepted || bet.AutoCashOut is not { } target) continue;
            if (target >= _crashPoint || target > current) continue;

            var session = _sessions.FindById(bet.SessionId);
            if (session is not null) ApplyCashOut(bet, session, target);
        }
    }

    private void ApplyCashOut(PlayerBet bet, PlayerSession session, decimal multiplier)
    {
        var payout = CrashMath.Payout(bet.Stake, multiplier);
        bet.Status = BetStatus.CashedOut;
        bet.CashOutMultiplier = multiplier;
        bet.Payout = payout;
        session.Balance += payout;

        _logger.LogInformation("AUDIT CashOutAccepted bet={BetId} round={RoundId} player={PlayerTag} multiplier={Multiplier} payout={Payout}", bet.BetId, bet.RoundId, bet.PlayerTag, multiplier, payout);
        _events.Publish(new CashOutAccepted(bet.ToView()));
        _events.Publish(new BalanceUpdated(session.Id, session.Balance));
    }

    private void BroadcastMultiplier(DateTimeOffset now)
    {
        if ((now - _lastBroadcast).TotalMilliseconds < _options.MultiplierBroadcastMs) return;
        _lastBroadcast = now;
        var elapsed = now - _startedAt;
        _events.Publish(new MultiplierUpdated(_roundId, (long)elapsed.TotalMilliseconds, CrashMath.FloorTwoPlaces(CrashMath.MultiplierAt(elapsed, _options.GrowthRate))));
    }

    private void Crash(DateTimeOffset now)
    {
        MoveTo(RoundPhase.Crashed);
        _crashedAt = _crashAt;
        _phaseEndsAt = now.AddMilliseconds(_options.CrashHoldMs);
        _logger.LogInformation("AUDIT RoundCrashed round={RoundId} crashPoint={CrashPoint} bets={BetCount}", _roundId, _crashPoint, _bets.Count);
        _events.Publish(new RoundCrashed(_roundId, _crashPoint, (long)(_crashAt - _startedAt).TotalMilliseconds, _crashedAt));
    }

    private void Settle(DateTimeOffset now)
    {
        var settled = new List<SettledBet>(_bets.Count);
        foreach (var bet in _bets)
        {
            if (bet.Settled) continue;
            if (bet.Status == BetStatus.Accepted) bet.Status = BetStatus.Lost;
            bet.Settled = true;
            var view = bet.ToView();
            settled.Add(new SettledBet(bet.SessionId, view));
            _logger.LogInformation("AUDIT BetSettled bet={BetId} round={RoundId} status={Status} payout={Payout}", bet.BetId, bet.RoundId, bet.Status, bet.Payout);
            _events.Publish(new BetSettled(view));
        }

        _records.AddRound(new RoundRecord(_roundId, _crashPoint, _startedAt, _crashedAt, settled));
        MoveTo(RoundPhase.Settled);
        _phaseEndsAt = now.AddMilliseconds(_options.SettledMs);
        _events.Publish(new RoundSettled(_roundId, _options.SettledMs));
    }

    private void MoveTo(RoundPhase next)
    {
        RoundStateMachine.EnsureCanTransition(_phase, next);
        _phase = next;
    }

    private decimal ClampBelowCrash(decimal multiplier) =>
        Math.Max(1m, Math.Min(multiplier, _crashPoint - CrashClampStep));
}
