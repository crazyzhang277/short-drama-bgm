using System;
using System.Globalization;
using Avalonia;
using Avalonia.Data.Converters;
using Avalonia.Media;
using Avalonia.Styling;

namespace BgmStudio.Converters;

public static class UiConverters
{
    public static readonly IValueConverter IntEquals = new FuncValueConverter<int, string?, bool>(
        (val, param) => int.TryParse(param, out var target) && val == target);

    public static readonly IValueConverter BoolToOpacity = new FuncValueConverter<bool, double>(
        v => v ? 1.0 : 0.42);

    public static readonly IValueConverter InverseBool = new FuncValueConverter<bool, bool>(
        v => !v);

    public static readonly IValueConverter StringNotEmpty = new FuncValueConverter<string?, bool>(
        s => !string.IsNullOrWhiteSpace(s));

    public static readonly IValueConverter PositiveInt = new FuncValueConverter<int, bool>(
        n => n > 0);

    public static readonly IValueConverter ToneToForeground = new FuncValueConverter<string?, IBrush>(tone =>
    {
        var dark = Application.Current?.ActualThemeVariant == ThemeVariant.Dark;
        return tone switch
        {
            "success" => new SolidColorBrush(Color.Parse(dark ? "#34D399" : "#059669")),
            "accent" => new SolidColorBrush(Color.Parse(dark ? "#60A5FA" : "#2563EB")),
            "warning" => new SolidColorBrush(Color.Parse(dark ? "#FBBF24" : "#D97706")),
            "danger" => new SolidColorBrush(Color.Parse(dark ? "#F87171" : "#DC2626")),
            _ => new SolidColorBrush(Color.Parse(dark ? "#A1A1AA" : "#6B7280")),
        };
    });

    public static readonly IValueConverter ToneToBackground = new FuncValueConverter<string?, IBrush>(tone =>
    {
        var dark = Application.Current?.ActualThemeVariant == ThemeVariant.Dark;
        return tone switch
        {
            "success" => new SolidColorBrush(Color.Parse(dark ? "#064E3B" : "#ECFDF5")),
            "accent" => new SolidColorBrush(Color.Parse(dark ? "#172554" : "#EFF6FF")),
            "warning" => new SolidColorBrush(Color.Parse(dark ? "#451A03" : "#FFFBEB")),
            "danger" => new SolidColorBrush(Color.Parse(dark ? "#450A0A" : "#FEF2F2")),
            _ => new SolidColorBrush(Color.Parse(dark ? "#24272E" : "#F3F4F6")),
        };
    });

    public static readonly IValueConverter ReadyToBrush = new FuncValueConverter<bool, IBrush>(ready =>
    {
        var dark = Application.Current?.ActualThemeVariant == ThemeVariant.Dark;
        return new SolidColorBrush(Color.Parse(ready
            ? (dark ? "#34D399" : "#10B981")
            : (dark ? "#FBBF24" : "#D97706")));
    });

    public static readonly IValueConverter FormatSec = new FuncValueConverter<double, string>(sec =>
    {
        var ts = TimeSpan.FromSeconds(Math.Max(0, sec));
        return ts.TotalHours >= 1 ? ts.ToString(@"hh\:mm\:ss") : ts.ToString(@"mm\:ss");
    });

    public static readonly IValueConverter TabToIndicatorTop = new FuncValueConverter<int, Thickness>(tab =>
    {
        // Inset 4px inside the active pill; 40px button + 4px gap = 44px pitch
        return new Thickness(4, Math.Clamp(tab, 0, 5) * 44 + 10, 0, 0);
    });
}
