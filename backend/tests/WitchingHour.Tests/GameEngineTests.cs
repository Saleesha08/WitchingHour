using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Time.Testing;
using WitchingHour.Api.Data;
using WitchingHour.Core.Abstractions;
using WitchingHour.Core.Domain;
using WitchingHour.Core.Engine;

namespace WitchingHour.Tests;

public sealed class CapturingSink : IGameEventSink
{
    public List<GameEvent> Events { get; } = [];
    public void Publish(GameEvent gameEvent) => Events.Add(gameEvent);
}

public sealed class EngineHarness
{
    public FakeTimeProvider Time { get; } = new(new DateTimeOffset(2026, 1, 1, 0, 0, 0, TimeSpan.Zero));
    public CapturingSink Sink { get; } = new();
    public GameOptions Options { get; } = new();
    public InMemorySessionRepository Sessions { get; }
    public InMemoryGameRecordRepository Records { get; } = new();
    public GameEngine Engine { get; }
    public Guid PlayerId { get; }

    public EngineHarness(params decimal[] crashPoints)
    {
        Sessions = new InMemorySessionRepository(Time, TimeSpan.FromHours(24));
        Engine = new GameEngine(Options, new ScriptedCrashPointProvider(crashPoints), Sessions, Records, Sink, Time, NullLogger<GameEngine>.Instance);
        PlayerId = AddPlayer("Witch-A");
    }

    public Guid AddPlayer(string tag, decimal balance = 1000m)
    {
        var id = Guid.NewGuid();
        Sessions.Add(new PlayerSession
        {
            Id = id,
            TokenHash = id.ToString(),
            PlayerTag = tag,
            CreatedAt = Time.GetUtcNow(),
            LastSeenAt = Time.GetUtcNow(),
            Balance = balance,
        });
        return id;
    }

    public RoundPhase Phase => Engine.GetState().Phase;
    public decimal Balance => Engine.GetBalance(PlayerId)!.Value;

    public void Advance(double milliseconds)
    {
        Time.Advance(TimeSpan.FromMilliseconds(milliseconds));
        Engine.Tick();
    }

    public void OpenBetting() => Advance(Options.WaitingMs);
    public void StartRound() => Advance(Options.CountdownMs);
    public void FlyTo(decimal multiplier) => Advance(CrashMath.TimeToReach(multiplier, Options.GrowthRate).TotalMilliseconds + 0.001);

    public BetResult Bet(decimal amount = 10m, decimal? auto = null, string requestId = "request-1", Guid? player = null) =>
        Engine.PlaceBet(player ?? PlayerId, amount, auto, requestId, null);
}

public class RoundLifecycleTests
{
    [Fact]
    public void Runs_rounds_through_every_phase_in_order()
    {
        var game = new EngineHarness(2m, 1.5m);
        var seen = new List<RoundPhase> { game.Phase };
        for (var i = 0; i < 800; i++)
        {
            game.Advance(50);
            if (game.Phase != seen[^1]) seen.Add(game.Phase);
        }

        Assert.Equal(
            [RoundPhase.Waiting, RoundPhase.Countdown, RoundPhase.Running, RoundPhase.Crashed, RoundPhase.Settled, RoundPhase.Waiting, RoundPhase.Countdown, RoundPhase.Running],
            seen.Take(8));
        Assert.Equal([1.5m, 2m], game.Records.GetRecentRounds(10).TakeLast(2).Select(round => round.CrashPoint));
    }

    [Fact]
    public void Never_reveals_the_crash_point_before_the_crash()
    {
        var game = new EngineHarness(3m);
        Assert.Null(game.Engine.GetState().CrashPoint);
        game.OpenBetting();
        Assert.Null(game.Engine.GetState().CrashPoint);
        game.StartRound();
        game.FlyTo(2m);
        Assert.Null(game.Engine.GetState().CrashPoint);
        Assert.DoesNotContain(game.Sink.Events, gameEvent => gameEvent is RoundCrashed);
        game.FlyTo(3m);
        Assert.Equal(3m, game.Engine.GetState().CrashPoint);
    }

    [Fact]
    public void Multiplier_is_time_based_and_starts_at_one()
    {
        var game = new EngineHarness(100m);
        game.OpenBetting();
        game.StartRound();
        Assert.Equal(1m, game.Engine.GetState().Multiplier);
        game.FlyTo(2m);
        Assert.Equal(2m, game.Engine.GetState().Multiplier);
    }

    [Fact]
    public void Crash_at_one_ends_the_round_immediately()
    {
        var game = new EngineHarness(1m);
        game.OpenBetting();
        game.StartRound();
        Assert.Equal(RoundPhase.Crashed, game.Phase);
    }

    [Fact]
    public void A_long_stall_moves_on_rather_than_replaying_rounds()
    {
        var game = new EngineHarness(2m);
        var before = game.Engine.GetState().RoundId;
        game.Advance(TimeSpan.FromHours(6).TotalMilliseconds);
        Assert.True(game.Engine.GetState().RoundId - before <= 1);
    }

    [Theory]
    [InlineData(RoundPhase.Waiting, RoundPhase.Countdown, true)]
    [InlineData(RoundPhase.Settled, RoundPhase.Waiting, true)]
    [InlineData(RoundPhase.Waiting, RoundPhase.Running, false)]
    [InlineData(RoundPhase.Running, RoundPhase.Countdown, false)]
    [InlineData(RoundPhase.Crashed, RoundPhase.Running, false)]
    public void State_machine_allows_only_forward_steps(RoundPhase from, RoundPhase to, bool allowed)
    {
        Assert.Equal(allowed, RoundStateMachine.CanTransition(from, to));
    }
}

public class BettingTests
{
    [Fact]
    public void Accepts_a_bet_and_deducts_the_stake_once()
    {
        var game = new EngineHarness(2m);
        game.OpenBetting();
        var result = game.Bet();
        Assert.True(result.Succeeded);
        Assert.Equal(BetStatus.Accepted, result.Bet!.Status);
        Assert.Equal(990m, game.Balance);
        Assert.Contains(game.Sink.Events, gameEvent => gameEvent is BetAccepted);
    }

    [Fact]
    public void Rejects_bets_outside_the_betting_window()
    {
        var game = new EngineHarness(50m);
        Assert.Equal(GameErrorCode.BettingClosed, game.Bet().Error);
        game.OpenBetting();
        game.StartRound();
        Assert.Equal(GameErrorCode.BettingClosed, game.Bet().Error);
        Assert.Equal(1000m, game.Balance);
    }

    [Fact]
    public void Closes_betting_at_the_deadline_even_before_the_loop_ticks()
    {
        var game = new EngineHarness(50m);
        game.OpenBetting();
        game.Time.Advance(TimeSpan.FromMilliseconds(game.Options.CountdownMs));
        Assert.Equal(GameErrorCode.BettingClosed, game.Bet().Error);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-5)]
    [InlineData(0.5)]
    [InlineData(5000)]
    [InlineData(1.234)]
    public void Rejects_invalid_amounts(double amount)
    {
        var game = new EngineHarness(2m);
        game.OpenBetting();
        Assert.Equal(GameErrorCode.InvalidAmount, game.Bet((decimal)amount).Error);
        Assert.Equal(1000m, game.Balance);
    }

    [Fact]
    public void Rejects_a_bet_larger_than_the_balance()
    {
        var game = new EngineHarness(2m);
        var poor = game.AddPlayer("Witch-B", 5m);
        game.OpenBetting();
        Assert.Equal(GameErrorCode.InsufficientBalance, game.Bet(10m, player: poor).Error);
        Assert.Equal(5m, game.Engine.GetBalance(poor));
    }

    [Theory]
    [InlineData(1)]
    [InlineData(1.005)]
    [InlineData(99999)]
    public void Rejects_invalid_auto_cash_out(double auto)
    {
        var game = new EngineHarness(2m);
        game.OpenBetting();
        Assert.Equal(GameErrorCode.InvalidAutoCashOut, game.Bet(auto: (decimal)auto).Error);
    }

    [Fact]
    public void Repeating_a_request_id_returns_the_same_bet_without_charging_again()
    {
        var game = new EngineHarness(2m);
        game.OpenBetting();
        var first = game.Bet();
        var second = game.Bet();
        Assert.Equal(first.Bet!.BetId, second.Bet!.BetId);
        Assert.Equal(990m, game.Balance);
        Assert.Single(game.Sink.Events.OfType<BetAccepted>());
    }

    [Fact]
    public void A_second_bet_on_the_same_round_is_rejected()
    {
        var game = new EngineHarness(2m);
        game.OpenBetting();
        game.Bet();
        Assert.Equal(GameErrorCode.DuplicateBet, game.Bet(requestId: "request-2").Error);
        Assert.Equal(990m, game.Balance);
    }

    [Fact]
    public void Concurrent_duplicates_only_charge_once()
    {
        var game = new EngineHarness(2m);
        game.OpenBetting();
        Parallel.For(0, 64, i => game.Bet(requestId: $"request-{i % 8}"));
        Assert.Equal(990m, game.Balance);
        Assert.Single(game.Engine.GetState().Bets);
    }

    [Fact]
    public void Rejects_a_bet_for_another_round()
    {
        var game = new EngineHarness(2m);
        game.OpenBetting();
        var result = game.Engine.PlaceBet(game.PlayerId, 10m, null, "request-1", game.Engine.GetState().RoundId - 1);
        Assert.Equal(GameErrorCode.RoundMismatch, result.Error);
    }
}

public class CashOutTests
{
    private static (EngineHarness Game, Guid BetId) RunningBet(decimal crash = 5m, decimal? auto = null)
    {
        var game = new EngineHarness(crash);
        game.OpenBetting();
        var bet = game.Bet(auto: auto);
        game.StartRound();
        return (game, bet.Bet!.BetId);
    }

    [Fact]
    public void Pays_stake_times_multiplier_and_records_it()
    {
        var (game, betId) = RunningBet();
        game.FlyTo(2m);
        var result = game.Engine.CashOut(game.PlayerId, betId);
        Assert.True(result.Succeeded);
        Assert.Equal(BetStatus.CashedOut, result.Bet!.Status);
        Assert.Equal(2m, result.Bet.CashOutMultiplier);
        Assert.Equal(20m, result.Bet.Payout);
        Assert.Equal(1010m, game.Balance);
    }

    [Fact]
    public void Requesting_twice_only_credits_once()
    {
        var (game, betId) = RunningBet();
        game.FlyTo(2m);
        var first = game.Engine.CashOut(game.PlayerId, betId);
        game.Advance(1000);
        var second = game.Engine.CashOut(game.PlayerId, betId);
        Assert.Equal(first.Bet!.Payout, second.Bet!.Payout);
        Assert.Equal(first.Bet.CashOutMultiplier, second.Bet.CashOutMultiplier);
        Assert.Equal(1010m, game.Balance);
        Assert.Single(game.Sink.Events.OfType<CashOutAccepted>());
    }

    [Fact]
    public void Concurrent_cash_outs_only_credit_once()
    {
        var (game, betId) = RunningBet();
        game.FlyTo(2m);
        Parallel.For(0, 64, _ => game.Engine.CashOut(game.PlayerId, betId));
        Assert.Single(game.Sink.Events.OfType<CashOutAccepted>());
        Assert.Equal(1010m, game.Balance);
    }

    [Fact]
    public void Rejects_a_cash_out_arriving_after_the_crash_even_before_the_loop_ticks()
    {
        var (game, betId) = RunningBet(crash: 2m);
        game.Time.Advance(CrashMath.TimeToReach(2m, game.Options.GrowthRate) + TimeSpan.FromMilliseconds(1));
        var result = game.Engine.CashOut(game.PlayerId, betId);
        Assert.Equal(GameErrorCode.RoundCrashed, result.Error);
        Assert.Equal(990m, game.Balance);
    }

    [Fact]
    public void A_cash_out_just_before_the_crash_succeeds_below_the_crash_point()
    {
        var (game, betId) = RunningBet(crash: 2m);
        game.Advance(CrashMath.TimeToReach(2m, game.Options.GrowthRate).TotalMilliseconds - 1);
        var result = game.Engine.CashOut(game.PlayerId, betId);
        Assert.True(result.Succeeded);
        Assert.True(result.Bet!.CashOutMultiplier < 2m);
    }

    [Fact]
    public void Rejects_cash_out_before_the_round_starts()
    {
        var game = new EngineHarness(2m);
        game.OpenBetting();
        var bet = game.Bet();
        Assert.Equal(GameErrorCode.RoundNotRunning, game.Engine.CashOut(game.PlayerId, bet.Bet!.BetId).Error);
    }

    [Fact]
    public void Rejects_cashing_out_a_bet_that_does_not_exist()
    {
        var (game, _) = RunningBet();
        Assert.Equal(GameErrorCode.BetNotFound, game.Engine.CashOut(game.PlayerId, Guid.NewGuid()).Error);
    }

    [Fact]
    public void Rejects_cashing_out_someone_elses_bet()
    {
        var (game, betId) = RunningBet();
        var other = game.AddPlayer("Witch-B");
        game.FlyTo(2m);
        Assert.Equal(GameErrorCode.BetNotFound, game.Engine.CashOut(other, betId).Error);
        Assert.Equal(1000m, game.Engine.GetBalance(other));
    }

    [Fact]
    public void Auto_cash_out_pays_exactly_the_target_however_far_apart_ticks_are()
    {
        var (game, _) = RunningBet(auto: 1.5m);
        game.FlyTo(3m);
        var bet = Assert.Single(game.Engine.GetState().Bets);
        Assert.Equal(BetStatus.CashedOut, bet.Status);
        Assert.Equal(1.5m, bet.CashOutMultiplier);
        Assert.Equal(15m, bet.Payout);
        Assert.Equal(1005m, game.Balance);
    }

    [Fact]
    public void Auto_cash_out_at_exactly_the_crash_point_loses()
    {
        var (game, _) = RunningBet(crash: 2m, auto: 2m);
        game.FlyTo(2m);
        game.Advance(game.Options.CrashHoldMs);
        var bet = Assert.Single(game.Engine.GetState().Bets);
        Assert.Equal(BetStatus.Lost, bet.Status);
        Assert.Equal(990m, game.Balance);
    }

    [Fact]
    public void Auto_cash_out_still_wins_if_the_crash_passes_in_the_same_tick()
    {
        var (game, _) = RunningBet(crash: 2m, auto: 1.5m);
        game.Advance(60_000);
        Assert.Equal(1005m, game.Balance);
    }

    [Fact]
    public void Payouts_round_down_to_a_whole_cent()
    {
        Assert.Equal(1.43m, CrashMath.Payout(1.29m, 1.11m));
        Assert.Equal(11.5m, CrashMath.Payout(10m, 1.15m));
    }
}

public class SettlementTests
{
    [Fact]
    public void Marks_open_bets_lost_and_cashed_bets_won_with_records_kept()
    {
        var game = new EngineHarness(3m);
        var winner = game.AddPlayer("Witch-B");
        game.OpenBetting();
        game.Bet();
        var winning = game.Bet(50m, requestId: "request-b", player: winner);
        game.StartRound();
        game.FlyTo(2m);
        game.Engine.CashOut(winner, winning.Bet!.BetId);
        game.Advance(CrashMath.TimeToReach(3m, game.Options.GrowthRate).TotalMilliseconds);
        game.Advance(game.Options.CrashHoldMs);

        Assert.Equal(RoundPhase.Settled, game.Phase);
        var round = Assert.Single(game.Records.GetRecentRounds(5));
        Assert.Equal(3m, round.CrashPoint);
        Assert.Equal(BetStatus.Lost, Assert.Single(game.Records.GetPlayerBets(game.PlayerId, 5)).Status);
        Assert.Equal(BetStatus.CashedOut, Assert.Single(game.Records.GetPlayerBets(winner, 5)).Status);
        Assert.Equal(100m, game.Records.GetTopPayouts(5).Single().Payout);
        Assert.Equal(990m, game.Balance);
        Assert.Equal(1050m, game.Engine.GetBalance(winner));
    }

    [Fact]
    public void Settles_each_bet_once()
    {
        var game = new EngineHarness(2m);
        game.OpenBetting();
        game.Bet();
        game.StartRound();
        game.FlyTo(2m);
        game.Advance(game.Options.CrashHoldMs);
        game.Advance(10);
        game.Advance(10);
        Assert.Single(game.Sink.Events.OfType<BetSettled>());
    }

    [Fact]
    public void A_retried_cash_out_after_the_round_ended_reports_the_original_win()
    {
        var game = new EngineHarness(2m, 2m);
        game.OpenBetting();
        var bet = game.Bet();
        game.StartRound();
        game.FlyTo(1.5m);
        game.Engine.CashOut(game.PlayerId, bet.Bet!.BetId);
        var balance = game.Balance;
        game.Advance(CrashMath.TimeToReach(2m, game.Options.GrowthRate).TotalMilliseconds);
        game.Advance(game.Options.CrashHoldMs);
        game.Advance(game.Options.SettledMs);

        var retry = game.Engine.CashOut(game.PlayerId, bet.Bet.BetId);
        Assert.True(retry.Succeeded);
        Assert.Equal(balance, game.Balance);
    }

    [Fact]
    public void Starts_the_next_round_with_no_bets_carried_over()
    {
        var game = new EngineHarness(2m, 2m);
        game.OpenBetting();
        game.Bet();
        game.StartRound();
        game.FlyTo(2m);
        game.Advance(game.Options.CrashHoldMs);
        var settledRound = game.Engine.GetState().RoundId;
        game.Advance(game.Options.SettledMs);
        Assert.Empty(game.Engine.GetState().Bets);
        Assert.Equal(settledRound + 1, game.Engine.GetState().RoundId);
    }
}

public class CrashMathTests
{
    [Fact]
    public void Maps_the_uniform_range_onto_the_expected_curve()
    {
        Assert.Equal(1m, CrashMath.CrashPointFromUniform(0, 0.03, 1000m));
        Assert.Equal(1.94m, CrashMath.CrashPointFromUniform(0.5, 0.03, 1000m));
        Assert.Equal(1000m, CrashMath.CrashPointFromUniform(0.9999999, 0.03, 1000m));
    }

    [Fact]
    public void Secure_provider_matches_the_configured_distribution()
    {
        var options = new GameOptions { HouseEdge = 0.03 };
        var provider = new SecureCrashPointProvider(options);
        const int samples = 200_000;
        var atLeastTwo = 0;
        for (var i = 0; i < samples; i++)
        {
            var point = provider.Next();
            Assert.InRange(point, 1m, options.MaxCrashPoint);
            if (point >= 2m) atLeastTwo++;
        }
        // Theory says 48.5%.
        Assert.InRange(atLeastTwo / (double)samples, 0.475, 0.495);
    }

    [Fact]
    public void Scripted_provider_repeats_in_order_and_seeded_is_reproducible()
    {
        var scripted = new ScriptedCrashPointProvider([1.5m, 2m]);
        Assert.Equal([1.5m, 2m, 1.5m], new[] { scripted.Next(), scripted.Next(), scripted.Next() });

        var options = new GameOptions();
        var first = new SeededCrashPointProvider(7, options);
        var second = new SeededCrashPointProvider(7, options);
        Assert.Equal(first.Next(), second.Next());
    }

    [Fact]
    public void Options_validation_catches_bad_values()
    {
        Assert.Null(new GameOptions().Validate());
        Assert.NotNull(new GameOptions { GrowthRate = 0 }.Validate());
        Assert.NotNull(new GameOptions { HouseEdge = 1 }.Validate());
        Assert.NotNull(new GameOptions { MinBet = 0 }.Validate());
        Assert.NotNull(new GameOptions { ScriptedCrashPoints = [0.5m] }.Validate());
    }
}
