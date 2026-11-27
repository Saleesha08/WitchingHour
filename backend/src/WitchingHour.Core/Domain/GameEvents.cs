namespace WitchingHour.Core.Domain;

/// <summary>Everything the engine announces. Names match the SignalR hub contract.</summary>
public abstract record GameEvent;

public sealed record RoundStarting(long RoundId, long RemainingMs) : GameEvent;
public sealed record BettingOpened(long RoundId, long RemainingMs, DateTimeOffset ClosesAt) : GameEvent;
public sealed record BettingClosed(long RoundId) : GameEvent;
public sealed record RoundStarted(long RoundId, double GrowthRate, long ElapsedMs, DateTimeOffset StartedAt) : GameEvent;
public sealed record MultiplierUpdated(long RoundId, long ElapsedMs, decimal Multiplier) : GameEvent;
public sealed record RoundCrashed(long RoundId, decimal CrashPoint, long ElapsedMs, DateTimeOffset CrashedAt) : GameEvent;
public sealed record BetAccepted(BetView Bet) : GameEvent;
public sealed record CashOutAccepted(BetView Bet) : GameEvent;
public sealed record BetSettled(BetView Bet) : GameEvent;
public sealed record RoundSettled(long RoundId, long RemainingMs) : GameEvent;

/// <summary>Sent only to the player it belongs to.</summary>
public sealed record BalanceUpdated(Guid SessionId, decimal Balance) : GameEvent;
