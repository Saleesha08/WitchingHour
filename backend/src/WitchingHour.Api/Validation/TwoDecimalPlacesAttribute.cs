using System.ComponentModel.DataAnnotations;

namespace WitchingHour.Api.Validation;

/// <summary>Rejects values finer than a cent, rather than silently rounding someone's money.</summary>
[AttributeUsage(AttributeTargets.Property)]
public sealed class TwoDecimalPlacesAttribute : ValidationAttribute
{
    public TwoDecimalPlacesAttribute() : base("{0} can have at most 2 decimal places.")
    {
    }

    public override bool IsValid(object? value) => value is not decimal number || decimal.Round(number, 2) == number;
}
