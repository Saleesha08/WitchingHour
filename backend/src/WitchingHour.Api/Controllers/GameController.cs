using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using WitchingHour.Api.Configuration;
using WitchingHour.Api.Dtos;
using WitchingHour.Api.Security;
using WitchingHour.Api.Services;
using WitchingHour.Core.Abstractions;
using WitchingHour.Core.Engine;

namespace WitchingHour.Api.Controllers;

[ApiController]
[Route("api/game")]
public sealed class GameController(
    GameEngine engine,
    IGameRecordRepository records,
    ISessionRepository sessions,
    DemoSessionService demoSessions) : ControllerBase
{
    private const int MaxHistoryLimit = 500;
    private const int MaxBetListLimit = 200;
    private const int TopPayoutsLimit = 20;

    /// <summary>The current round. The crash point only appears once the round has crashed.</summary>
    [HttpGet("state")]
    [AllowAnonymous]
    public ActionResult<GameStateDto> GetState()
    {
        var state = engine.GetState();
        PlayerDto? player = null;
        if (User.SessionId() is { } sessionId
            && sessions.FindById(sessionId) is { } session
            && engine.GetBalance(sessionId) is { } balance)
        {
            player = new PlayerDto(session.PlayerTag, balance);
        }

        return new GameStateDto(
            state.RoundId,
            state.Phase,
            state.PhaseRemainingMs,
            state.BettingOpen,
            state.ElapsedMs,
            state.Multiplier,
            state.GrowthRate,
            state.CrashPoint,
            state.ServerTime,
            state.Bets.Select(BetDto.From).ToList(),
            state.Limits,
            player);
    }

    [HttpGet("history")]
    [AllowAnonymous]
    public ActionResult<IEnumerable<RoundSummaryDto>> GetHistory([FromQuery] int limit = 50)
    {
        return Ok(records
            .GetRecentRounds(Math.Clamp(limit, 1, MaxHistoryLimit))
            .Select(round => new RoundSummaryDto(round.RoundId, round.CrashPoint, round.CrashedAt)));
    }

    /// <summary>Only finished rounds are returned, so this cannot reveal a live crash point.</summary>
    [HttpGet("rounds/{roundId:long}")]
    [AllowAnonymous]
    public ActionResult<RoundDetailDto> GetRound(long roundId)
    {
        var round = records.FindRound(roundId);
        if (round is null) return Problem(statusCode: StatusCodes.Status404NotFound, title: "Round not found or not finished yet.");
        return new RoundDetailDto(round.RoundId, round.CrashPoint, round.StartedAt, round.CrashedAt, round.Bets.Select(settled => BetDto.From(settled.Bet)).ToList());
    }

    [HttpPost("demo-session")]
    [AllowAnonymous]
    [EnableRateLimiting(RateLimitPolicies.Sessions)]
    public ActionResult<DemoSessionDto> CreateDemoSession() => demoSessions.Create();

    [HttpPost("bets")]
    [Authorize]
    [EnableRateLimiting(RateLimitPolicies.Betting)]
    public ActionResult<BetResultDto> PlaceBet(PlaceBetRequest request)
    {
        var result = engine.PlaceBet(RequireSessionId(), request.Amount!.Value, request.AutoCashOut, request.ClientRequestId!, request.RoundId);
        return ToResponse(result);
    }

    [HttpPost("bets/{betId:guid}/cashout")]
    [Authorize]
    [EnableRateLimiting(RateLimitPolicies.Betting)]
    public ActionResult<BetResultDto> CashOut(Guid betId) => ToResponse(engine.CashOut(RequireSessionId(), betId));

    [HttpGet("bets/mine")]
    [Authorize]
    public ActionResult<IEnumerable<BetDto>> GetMyBets([FromQuery] int limit = 100)
    {
        return Ok(records.GetPlayerBets(RequireSessionId(), Math.Clamp(limit, 1, MaxBetListLimit)).Select(BetDto.From));
    }

    [HttpGet("bets/top")]
    [AllowAnonymous]
    public ActionResult<IEnumerable<BetDto>> GetTopPayouts()
    {
        return Ok(records.GetTopPayouts(TopPayoutsLimit).Select(BetDto.From));
    }

    private Guid RequireSessionId() =>
        User.SessionId() ?? throw new InvalidOperationException("Authorize should have rejected this request.");

    private ActionResult<BetResultDto> ToResponse(BetResult result)
    {
        if (result.Succeeded) return new BetResultDto(BetDto.From(result.Bet!), result.Balance);

        var error = result.Error!.Value;
        var problem = new ProblemDetails
        {
            Status = StatusFor(error),
            Title = "The request was rejected.",
            Detail = result.Message,
        };
        problem.Extensions["code"] = ErrorCodeFormat.ToWire(error);
        return new ObjectResult(problem) { StatusCode = problem.Status };
    }

    private static int StatusFor(GameErrorCode error) => error switch
    {
        GameErrorCode.InvalidAmount or GameErrorCode.InvalidAutoCashOut => StatusCodes.Status400BadRequest,
        GameErrorCode.BetNotFound => StatusCodes.Status404NotFound,
        GameErrorCode.SessionNotFound => StatusCodes.Status401Unauthorized,
        _ => StatusCodes.Status409Conflict,
    };
}
