using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.SignalR.Client;

namespace WitchingHour.Tests;

/// <summary>Short, scripted rounds against the real pipeline: HTTP, auth, game loop and SignalR.</summary>
public sealed class FastGameFactory : WebApplicationFactory<Program>
{
    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Development");
        builder.UseSetting("Game:WaitingMs", "50");
        builder.UseSetting("Game:CountdownMs", "700");
        builder.UseSetting("Game:CrashHoldMs", "50");
        builder.UseSetting("Game:SettledMs", "50");
        builder.UseSetting("Game:TickMs", "10");
        builder.UseSetting("Game:GrowthRate", "1.0");
        builder.UseSetting("Game:ScriptedCrashPoints:0", "3");
    }
}

public class ApiIntegrationTests(FastGameFactory factory) : IClassFixture<FastGameFactory>
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(20);

    private async Task<(HttpClient Client, string Token)> NewPlayerAsync()
    {
        var client = factory.CreateClient();
        var response = await client.PostAsync("/api/game/demo-session", null);
        response.EnsureSuccessStatusCode();
        var session = await response.Content.ReadFromJsonAsync<JsonElement>();
        var token = session.GetProperty("sessionToken").GetString()!;
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return (client, token);
    }

    private static async Task<JsonElement> GetStateAsync(HttpClient client) =>
        await client.GetFromJsonAsync<JsonElement>("/api/game/state");

    private static async Task WaitForPhaseAsync(HttpClient client, string phase)
    {
        var deadline = DateTime.UtcNow + Timeout;
        while (DateTime.UtcNow < deadline)
        {
            var state = await GetStateAsync(client);
            if (state.GetProperty("phase").GetString() == phase && (phase != "COUNTDOWN" || state.GetProperty("phaseRemainingMs").GetInt64() > 350)) return;
            await Task.Delay(5);
        }
        throw new TimeoutException($"Never reached {phase}");
    }

    private static Task<HttpResponseMessage> PostBetAsync(HttpClient client, decimal amount, string requestId, decimal? auto = null) =>
        client.PostAsJsonAsync("/api/game/bets", new { amount, autoCashOut = auto, clientRequestId = requestId });

    [Fact]
    public async Task Creating_a_session_returns_a_token_and_starting_balance()
    {
        var (client, _) = await NewPlayerAsync();
        var state = await GetStateAsync(client);
        Assert.Equal(1000m, state.GetProperty("player").GetProperty("balance").GetDecimal());
    }

    [Fact]
    public async Task Betting_requires_a_session()
    {
        var anonymous = factory.CreateClient();
        var response = await PostBetAsync(anonymous, 10m, "request-anon");
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);

        var state = await GetStateAsync(anonymous);
        Assert.Equal(JsonValueKind.Null, state.GetProperty("player").ValueKind);
    }

    [Fact]
    public async Task A_token_that_was_never_issued_is_rejected()
    {
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", "made-up-token");
        var response = await PostBetAsync(client, 10m, "request-fake");
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task Malformed_bets_get_a_validation_error_without_reaching_the_wallet()
    {
        var (client, _) = await NewPlayerAsync();
        Assert.Equal(HttpStatusCode.BadRequest, (await PostBetAsync(client, 0m, "request-zero")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await PostBetAsync(client, 1.234m, "request-prec")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync("/api/game/bets", new { amount = 10m })).StatusCode);
        var state = await GetStateAsync(client);
        Assert.Equal(1000m, state.GetProperty("player").GetProperty("balance").GetDecimal());
    }

    [Fact]
    public async Task Full_round_over_http_with_duplicate_protection()
    {
        var (client, _) = await NewPlayerAsync();
        await WaitForPhaseAsync(client, "COUNTDOWN");

        var first = await PostBetAsync(client, 10m, "request-full");
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        var accepted = await first.Content.ReadFromJsonAsync<JsonElement>();
        var betId = accepted.GetProperty("bet").GetProperty("betId").GetString();
        Assert.Equal("ACCEPTED", accepted.GetProperty("bet").GetProperty("status").GetString());
        Assert.Equal(990m, accepted.GetProperty("balance").GetDecimal());

        // The same request again: same bet, no second charge.
        var retried = await (await PostBetAsync(client, 10m, "request-full")).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(betId, retried.GetProperty("bet").GetProperty("betId").GetString());
        Assert.Equal(990m, retried.GetProperty("balance").GetDecimal());

        // A different request on the same round: rejected.
        var duplicate = await PostBetAsync(client, 10m, "request-second");
        Assert.Equal(HttpStatusCode.Conflict, duplicate.StatusCode);
        var problem = await duplicate.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("DUPLICATE_BET", problem.GetProperty("code").GetString());

        // The crash point stays hidden during the flight.
        await WaitForPhaseAsync(client, "RUNNING");
        Assert.Equal(JsonValueKind.Null, (await GetStateAsync(client)).GetProperty("crashPoint").ValueKind);

        var cashOut = await client.PostAsync($"/api/game/bets/{betId}/cashout", null);
        Assert.Equal(HttpStatusCode.OK, cashOut.StatusCode);
        var cashed = await cashOut.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("CASHED_OUT", cashed.GetProperty("bet").GetProperty("status").GetString());
        var balanceAfter = cashed.GetProperty("balance").GetDecimal();
        Assert.True(balanceAfter >= 1000m);

        var again = await (await client.PostAsync($"/api/game/bets/{betId}/cashout", null)).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(balanceAfter, again.GetProperty("balance").GetDecimal());

        // The round finishes, and appears in history and in the player's bets.
        await WaitForPhaseAsync(client, "SETTLED");
        var state = await GetStateAsync(client);
        Assert.Equal(3m, state.GetProperty("crashPoint").GetDecimal());

        var roundId = state.GetProperty("roundId").GetInt64();
        var round = await client.GetFromJsonAsync<JsonElement>($"/api/game/rounds/{roundId}");
        Assert.Equal(3m, round.GetProperty("crashPoint").GetDecimal());

        var history = await client.GetFromJsonAsync<JsonElement>("/api/game/history");
        Assert.True(history.GetArrayLength() > 0);

        var mine = await client.GetFromJsonAsync<JsonElement>("/api/game/bets/mine");
        Assert.Equal(betId, mine[0].GetProperty("betId").GetString());
    }

    [Fact]
    public async Task A_round_still_in_play_cannot_be_fetched()
    {
        var (client, _) = await NewPlayerAsync();
        var liveRound = (await GetStateAsync(client)).GetProperty("roundId").GetInt64() + 1;
        var response = await client.GetAsync($"/api/game/rounds/{liveRound}");
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task Another_player_cannot_cash_out_your_bet()
    {
        var (owner, _) = await NewPlayerAsync();
        var (thief, _) = await NewPlayerAsync();
        await WaitForPhaseAsync(owner, "COUNTDOWN");
        var placed = await (await PostBetAsync(owner, 10m, "request-owner")).Content.ReadFromJsonAsync<JsonElement>();
        await WaitForPhaseAsync(owner, "RUNNING");

        var response = await thief.PostAsync($"/api/game/bets/{placed.GetProperty("bet").GetProperty("betId").GetString()}/cashout", null);
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task SignalR_delivers_the_round_lifecycle_and_private_balance_updates()
    {
        var (client, token) = await NewPlayerAsync();
        var seen = new List<string>();
        var crashed = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        var balance = new TaskCompletionSource<decimal>(TaskCreationOptions.RunContinuationsAsynchronously);

        await using var hub = new HubConnectionBuilder()
            .WithUrl(new Uri(factory.Server.BaseAddress, "/hubs/game"), options =>
            {
                options.HttpMessageHandlerFactory = _ => factory.Server.CreateHandler();
                options.Transports = Microsoft.AspNetCore.Http.Connections.HttpTransportType.LongPolling;
                options.AccessTokenProvider = () => Task.FromResult<string?>(token);
            })
            .Build();

        foreach (var name in new[] { "RoundStarting", "BettingOpened", "BettingClosed", "RoundStarted", "MultiplierUpdated", "BetAccepted", "CashOutAccepted", "BetSettled", "RoundSettled" })
        {
            hub.On<JsonElement>(name, _ =>
            {
                lock (seen)
                {
                    seen.Add(name);
                }
            });
        }
        hub.On<JsonElement>("BalanceUpdated", payload => balance.TrySetResult(payload.GetProperty("balance").GetDecimal()));
        hub.On<JsonElement>("RoundCrashed", payload => crashed.TrySetResult(payload));

        await hub.StartAsync();
        await WaitForPhaseAsync(client, "COUNTDOWN");
        await PostBetAsync(client, 10m, "request-signalr", auto: 1.2m);

        Assert.Equal(990m, await balance.Task.WaitAsync(Timeout));
        var crash = await crashed.Task.WaitAsync(Timeout);
        Assert.Equal(3m, crash.GetProperty("crashPoint").GetDecimal());

        await WaitForPhaseAsync(client, "SETTLED");
        await Task.Delay(100);
        lock (seen)
        {
            foreach (var name in new[] { "BetAccepted", "BettingClosed", "RoundStarted", "MultiplierUpdated", "CashOutAccepted", "BetSettled" })
            {
                Assert.Contains(name, seen);
            }
        }
    }
}
