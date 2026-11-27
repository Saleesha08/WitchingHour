using System.Text.Json;
using System.Text.Json.Serialization;
using WitchingHour.Core.Engine;

namespace WitchingHour.Api.Configuration;

public static class RateLimitPolicies
{
    public const string Sessions = "sessions";
    public const string Betting = "betting";
}

public static class ErrorCodeFormat
{
    /// <summary>BettingClosed becomes BETTING_CLOSED, matching how enums appear in JSON.</summary>
    public static string ToWire(GameErrorCode code) => JsonNamingPolicy.SnakeCaseUpper.ConvertName(code.ToString());
}

public static class JsonSetup
{
    /// <summary>The API and SignalR share this, so enums look the same on both.</summary>
    public static void Configure(JsonSerializerOptions options)
    {
        options.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
        options.Converters.Add(new JsonStringEnumConverter(JsonNamingPolicy.SnakeCaseUpper));
    }
}
