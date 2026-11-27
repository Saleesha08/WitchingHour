namespace WitchingHour.Core.Domain;

public enum RoundPhase
{
    Waiting,
    Countdown,
    Running,
    Crashed,
    Settled,
}

public enum BetStatus
{
    Accepted,
    CashedOut,
    Lost,
}

public sealed class PlayerSession
{
    public required Guid Id { get; init; }
    public required string TokenHash { get; init; }
    public required string PlayerTag { get; init; }
    public required DateTimeOffset CreatedAt { get; init; }
    public DateTimeOffset LastSeenAt { get; set; }

    /// <summary>Only ever changed by the engine, under its lock.</summary>
    public decimal Balance { get; set; }
}

public sealed class PlayerBet
{
    public required Guid BetId { get; init; }
    public required long RoundId { get; init; }
    public required Guid SessionId { get; init; }
    public required string PlayerTag { get; init; }
    public required string ClientRequestId { get; init; }
    public required decimal Stake { get; init; }
    public decimal? AutoCashOut { get; init; }
    public required DateTimeOffset PlacedAt { get; init; }
    public decimal? CashOutMultiplier { get; set; }
    public decimal? Payout { get; set; }
    public BetStatus Status { get; set; } = BetStatus.Accepted;
    public bool Settled { get; set; }

    public BetView ToView() => new(BetId, RoundId, PlayerTag, Stake, AutoCashOut, CashOutMultiplier, Payout, Status, Settled, PlacedAt);
}

/// <summary>An immutable copy of a bet, safe to hand out of the engine's lock.</summary>
public sealed record BetView(
    Guid BetId,
    long RoundId,
    string PlayerTag,
    decimal Stake,
    decimal? AutoCashOut,
    decimal? CashOutMultiplier,
    decimal? Payout,
    BetStatus Status,
    bool Settled,
    DateTimeOffset PlacedAt);

public sealed record RoundRecord(
    long RoundId,
    decimal CrashPoint,
    DateTimeOffset StartedAt,
    DateTimeOffset CrashedAt,
    IReadOnlyList<SettledBet> Bets);

public sealed record SettledBet(Guid SessionId, BetView Bet);

public sealed record GameLimits(decimal MinBet, decimal MaxBet, decimal MinAutoCashOut, decimal MaxAutoCashOut);

public sealed record GameStateSnapshot(
    long RoundId,
    RoundPhase Phase,
    long PhaseRemainingMs,
    bool BettingOpen,
    long ElapsedMs,
    decimal Multiplier,
    double GrowthRate,
    decimal? CrashPoint,
    DateTimeOffset ServerTime,
    IReadOnlyList<BetView> Bets,
    GameLimits Limits);
