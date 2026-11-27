using System.Globalization;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.Options;
using WitchingHour.Api.Configuration;
using WitchingHour.Api.Data;
using WitchingHour.Api.Hubs;
using WitchingHour.Api.Security;
using WitchingHour.Api.Services;
using WitchingHour.Core.Abstractions;
using WitchingHour.Core.Engine;

// Money must not parse or print differently depending on the locale of the host machine.
CultureInfo.DefaultThreadCurrentCulture = CultureInfo.InvariantCulture;
CultureInfo.DefaultThreadCurrentUICulture = CultureInfo.InvariantCulture;

var builder = WebApplication.CreateBuilder(args);
var services = builder.Services;

services.AddOptions<GameOptions>()
    .Bind(builder.Configuration.GetSection(GameOptions.SectionName))
    .Validate(options => options.Validate() is null, "Game configuration is invalid. See GameOptions.Validate.")
    .ValidateOnStart();
services.AddSingleton(provider => provider.GetRequiredService<IOptions<GameOptions>>().Value);
services.AddSingleton(TimeProvider.System);

// In-memory for now. Replacing these two registrations is how SQL Server arrives later.
services.AddSingleton<ISessionRepository>(provider => new InMemorySessionRepository(
    provider.GetRequiredService<TimeProvider>(),
    TimeSpan.FromHours(provider.GetRequiredService<GameOptions>().SessionIdleHours)));
services.AddSingleton<IGameRecordRepository, InMemoryGameRecordRepository>();

services.AddSingleton<ICrashPointProvider>(provider =>
{
    var options = provider.GetRequiredService<GameOptions>();
    var deterministic = options.ScriptedCrashPoints.Count > 0 || options.Seed is not null;
    if (deterministic && !provider.GetRequiredService<IHostEnvironment>().IsDevelopment())
    {
        throw new InvalidOperationException("Scripted or seeded crash points are only allowed in Development.");
    }
    if (options.ScriptedCrashPoints.Count > 0) return new ScriptedCrashPointProvider(options.ScriptedCrashPoints);
    if (options.Seed is { } seed) return new SeededCrashPointProvider(seed, options);
    return new SecureCrashPointProvider(options);
});

services.AddSingleton<SignalRGameEventSink>();
services.AddSingleton<IGameEventSink>(provider => provider.GetRequiredService<SignalRGameEventSink>());
services.AddHostedService(provider => provider.GetRequiredService<SignalRGameEventSink>());
services.AddSingleton(provider => new GameEngine(
    provider.GetRequiredService<GameOptions>(),
    provider.GetRequiredService<ICrashPointProvider>(),
    provider.GetRequiredService<ISessionRepository>(),
    provider.GetRequiredService<IGameRecordRepository>(),
    provider.GetRequiredService<IGameEventSink>(),
    provider.GetRequiredService<TimeProvider>(),
    provider.GetRequiredService<ILogger<GameEngine>>()));
services.AddHostedService<GameLoopService>();
services.AddSingleton<DemoSessionService>();

services.AddControllers().AddJsonOptions(options => JsonSetup.Configure(options.JsonSerializerOptions));
services.AddSignalR().AddJsonProtocol(options => JsonSetup.Configure(options.PayloadSerializerOptions));
services.AddProblemDetails();

services.AddAuthentication(DemoSessionAuthHandler.SchemeName)
    .AddScheme<AuthenticationSchemeOptions, DemoSessionAuthHandler>(DemoSessionAuthHandler.SchemeName, _ => { });
services.AddAuthorization();

var allowedOrigins = builder.Configuration.GetSection("Cors:AllowedOrigins").Get<string[]>() ?? [];
services.AddCors(options => options.AddDefaultPolicy(policy => policy
    .WithOrigins(allowedOrigins)
    .AllowAnyHeader()
    .AllowAnyMethod()
    .AllowCredentials()));

services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.AddPolicy(RateLimitPolicies.Sessions, context => RateLimitPartition.GetFixedWindowLimiter(
        context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 20, Window = TimeSpan.FromMinutes(1) }));
    options.AddPolicy(RateLimitPolicies.Betting, context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.SessionId()?.ToString() ?? context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 30, Window = TimeSpan.FromSeconds(10) }));
});

var app = builder.Build();

app.UseExceptionHandler();
app.UseStatusCodePages();
app.UseCors();
app.UseAuthentication();
app.UseAuthorization();
app.UseRateLimiter();

app.MapControllers();
app.MapHub<GameHub>("/hubs/game");
app.MapGet("/health", () => Results.Ok(new { status = "ok" }));

app.Run();

/// <summary>Exposed so integration tests can host the app.</summary>
public partial class Program;
