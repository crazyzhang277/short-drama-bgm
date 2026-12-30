using System;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Media;
using Avalonia.Threading;

namespace BgmStudio.Controls;

/// <summary>
/// Minimal 3-bar GPU-rendered audio equalizer that smoothly animates when active.
/// </summary>
public sealed class EqualizerControl : Control
{
    public static readonly StyledProperty<bool> IsActiveProperty =
        AvaloniaProperty.Register<EqualizerControl, bool>(nameof(IsActive));

    public static readonly StyledProperty<IBrush?> BarBrushProperty =
        AvaloniaProperty.Register<EqualizerControl, IBrush?>(nameof(BarBrush));

    public bool IsActive
    {
        get => GetValue(IsActiveProperty);
        set => SetValue(IsActiveProperty, value);
    }

    public IBrush? BarBrush
    {
        get => GetValue(BarBrushProperty);
        set => SetValue(BarBrushProperty, value);
    }

    private readonly DispatcherTimer _timer;
    private double _phase;

    static EqualizerControl()
    {
        AffectsRender<EqualizerControl>(IsActiveProperty, BarBrushProperty);
    }

    public EqualizerControl()
    {
        Width = 14;
        Height = 14;
        _timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(33) };
        _timer.Tick += (_, _) =>
        {
            _phase += 0.24;
            InvalidateVisual();
        };
    }

    protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
    {
        base.OnPropertyChanged(change);
        if (change.Property == IsActiveProperty)
        {
            if (IsActive) _timer.Start();
            else _timer.Stop();
            InvalidateVisual();
        }
    }

    protected override void OnDetachedFromVisualTree(VisualTreeAttachmentEventArgs e)
    {
        _timer.Stop();
        base.OnDetachedFromVisualTree(e);
    }

    public override void Render(DrawingContext context)
    {
        base.Render(context);
        var brush = BarBrush ?? Brushes.DodgerBlue;
        double w = Bounds.Width;
        double h = Bounds.Height;
        double barW = 2.6;
        double gap = 2.2;
        double startX = (w - (barW * 3 + gap * 2)) / 2.0;

        for (int i = 0; i < 3; i++)
        {
            double frac = IsActive
                ? 0.28 + 0.68 * (0.5 + 0.5 * Math.Sin(_phase + i * 1.45))
                : (i == 1 ? 0.62 : 0.36);
            double barH = Math.Max(3.0, h * frac);
            double x = startX + i * (barW + gap);
            double y = h - barH;
            context.DrawRectangle(brush, null, new RoundedRect(new Rect(x, y, barW, barH), 1.3));
        }
    }
}
