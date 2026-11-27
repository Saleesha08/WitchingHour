using System.ComponentModel.DataAnnotations;
using WitchingHour.Api.Validation;
using WitchingHour.Core.Domain;

namespace WitchingHour.Api.Dtos;

public sealed record PlaceBetRequest
{
    [Required, TwoDecimalPlaces, Range(typeof(decimal), "0.01", "1000000", ParseLimitsInInvariantCulture = true, ConvertValueInInvariantCulture = true, ErrorMessage = "Bet amount must be greater than zero.")]
    public decimal? Amount { get; init; }

    [TwoDecimalPlaces, Range(typeof(decimal), "1.01", "1000000", ParseLimitsInInvariantCulture = true, ConvertValueInInvariantCulture = true, ErrorMessage = "Auto cash-out must be above 1.00x.")]
    public decimal? AutoCashOut { get; init; }

    /// <summary>Generated once per click. Repeating it returns the original bet with no second charge.</summary>
    [Required, StringLength(64, MinimumLength = 8)]
    public string? ClientRequestId { get; init; }

    public long? RoundId { get; init; }
}

public sealed record BetDto(
    Guid BetId,
    long RoundId,
    string PlayerTag,
    decimal Stake,
    decimal? AutoCashOut,
    decimal? CashOutMultiplier,
    decimal? Payout,
    BetStatus Status,
    bool Settled,
    DateTimeOffset PlacedAt)
{
    public static BetDto From(BetView bet) => new(bet.BetId, bet.RoundId, bet.PlayerTag, bet.Stake, bet.AutoCashOut, bet.CashOutMultiplier, bet.Payout, bet.Status, bet.Settled, bet.PlacedAt);
}

public sealed record BetResultDto(BetDto Bet, decimal Balance);

public sealed record DemoSessionDto(string SessionToken, string PlayerTag, decimal Balance);

public sealed record PlayerDto(string PlayerTag, decimal Balance);

public sealed record GameStateDto(
    long RoundId,
    RoundPhase Phase,
    long PhaseRemainingMs,
    bool BettingOpen,
    long ElapsedMs,
    decimal Multiplier,
    double GrowthRate,
    decimal? CrashPoint,
    DateTimeOffset ServerTime,
    IReadOnlyList<BetDto> Bets,
    GameLimits Limits,
    PlayerDto? Player);

public sealed record RoundSummaryDto(long RoundId, decimal CrashPoint, DateTimeOffset CrashedAt);

public sealed record RoundDetailDto(long RoundId, decimal CrashPoint, DateTimeOffset StartedAt, DateTimeOffset CrashedAt, IReadOnlyList<BetDto> Bets);

// SignalR payloads. One record per message on /hubs/game.
public sealed record BetEventDto(BetDto Bet);
public sealed record BalanceDto(decimal Balance);
