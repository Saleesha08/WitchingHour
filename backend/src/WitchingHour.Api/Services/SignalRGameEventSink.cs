using System.Threading.Channels;
using Microsoft.AspNetCore.SignalR;
using WitchingHour.Api.Dtos;
using WitchingHour.Api.Hubs;
using WitchingHour.Core.Abstractions;
using WitchingHour.Core.Domain;

namespace WitchingHour.Api.Services;

/// <summary>
/// The engine publishes while holding its lock, so it cannot wait on the network. Events go into a
/// channel, which keeps their order, and a single background reader sends them to clients.
/// </summary>
public sealed class SignalRGameEventSink : BackgroundService, IGameEventSink
{
    private readonly Channel<GameEvent> _channel = Channel.CreateUnbounded<GameEvent>(new UnboundedChannelOptions { SingleReader = true });
    private readonly IHubContext<GameHub> _hub;
    private readonly ILogger<SignalRGameEventSink> _logger;

    public SignalRGameEventSink(IHubContext<GameHub> hub, ILogger<SignalRGameEventSink> logger)
    {
        _hub = hub;
        _logger = logger;
    }

    public void Publish(GameEvent gameEvent) => _channel.Writer.TryWrite(gameEvent);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            await foreach (var gameEvent in _channel.Reader.ReadAllAsync(stoppingToken))
            {
                try
                {
                    await SendAsync(gameEvent, stoppingToken);
                }
                catch (Exception exception) when (exception is not OperationCanceledException)
                {
                    _logger.LogError(exception, "Failed to broadcast {EventType}", gameEvent.GetType().Name);
                }
            }
        }
        catch (OperationCanceledException)
        {
            // Normal shutdown.
        }
    }

    private Task SendAsync(GameEvent gameEvent, CancellationToken token)
    {
        var all = _hub.Clients.All;
        return gameEvent switch
        {
            RoundStarting e => all.SendAsync(nameof(RoundStarting), new { e.RoundId, e.RemainingMs }, token),
            BettingOpened e => all.SendAsync(nameof(BettingOpened), new { e.RoundId, e.RemainingMs, e.ClosesAt }, token),
            BettingClosed e => all.SendAsync(nameof(BettingClosed), new { e.RoundId }, token),
            RoundStarted e => all.SendAsync(nameof(RoundStarted), new { e.RoundId, e.GrowthRate, e.ElapsedMs, e.StartedAt }, token),
            MultiplierUpdated e => all.SendAsync(nameof(MultiplierUpdated), new { e.RoundId, e.ElapsedMs, e.Multiplier }, token),
            RoundCrashed e => all.SendAsync(nameof(RoundCrashed), new { e.RoundId, e.CrashPoint, e.ElapsedMs, e.CrashedAt }, token),
            BetAccepted e => all.SendAsync(nameof(BetAccepted), new BetEventDto(BetDto.From(e.Bet)), token),
            CashOutAccepted e => all.SendAsync(nameof(CashOutAccepted), new BetEventDto(BetDto.From(e.Bet)), token),
            BetSettled e => all.SendAsync(nameof(BetSettled), new BetEventDto(BetDto.From(e.Bet)), token),
            RoundSettled e => all.SendAsync(nameof(RoundSettled), new { e.RoundId, e.RemainingMs }, token),
            BalanceUpdated e => _hub.Clients.Group(GameHub.PlayerGroup(e.SessionId)).SendAsync(nameof(BalanceUpdated), new BalanceDto(e.Balance), token),
            _ => Task.CompletedTask,
        };
    }
}
