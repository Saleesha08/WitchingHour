using WitchingHour.Core.Engine;

namespace WitchingHour.Api.Services;

/// <summary>Drives the engine forward. The engine decides what happens; this only keeps time.</summary>
public sealed class GameLoopService(GameEngine engine, GameOptions options, ILogger<GameLoopService> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(options.TickMs));
        logger.LogInformation("Game loop started, ticking every {TickMs}ms", options.TickMs);
        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                try
                {
                    engine.Tick();
                }
                catch (Exception exception)
                {
                    // One bad tick must not silently end the game for everybody.
                    logger.LogError(exception, "Game loop tick failed");
                }
            }
        }
        catch (OperationCanceledException)
        {
            logger.LogInformation("Game loop stopped");
        }
    }
}
