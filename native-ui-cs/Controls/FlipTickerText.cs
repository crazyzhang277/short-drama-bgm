using System;
using System.Collections.Generic;
using Avalonia;
using Avalonia.Animation;
using Avalonia.Animation.Easings;
using Avalonia.Controls;
using Avalonia.Media;
using Avalonia.Styling;
using Avalonia.Threading;

namespace BgmStudio.Controls;

/// <summary>
/// Smooth vertical flip-down rotating text ticker shown only during active background tasks.
/// </summary>
public sealed class FlipTickerText : UserControl
{
    public static readonly StyledProperty<bool> IsActiveProperty =
        AvaloniaProperty.Register<FlipTickerText, bool>(nameof(IsActive));

    public bool IsActive
    {
        get => GetValue(IsActiveProperty);
        set => SetValue(IsActiveProperty, value);
    }

    private static readonly string[] DefaultTips =
    [
        "全部在本地离线处理，不上传任何视频与台词",
        "首次提取后自动缓存，下次点击生成将瞬间完成",
        "正在过滤正反打镜头，定位真正需要换曲的转场点",
        "复制后直接粘贴到 DeepSeek / 豆包 / Kimi / Gemini 即可",
        "可随时点击右上角「停止」，已完成的集数会自动保留",
    ];

    private readonly TextBlock _slotA;
    private readonly TextBlock _slotB;
    private readonly DispatcherTimer _timer;
    private int _tipIndex;
    private bool _showingA = true;

    public FlipTickerText()
    {
        Height = 20;
        ClipToBounds = true;

        _slotA = CreateLabel(DefaultTips[0]);
        _slotB = CreateLabel("");
        _slotB.Opacity = 0;

        Content = new Panel
        {
            ClipToBounds = true,
            Children = { _slotA, _slotB }
        };

        _timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(2800) };
        _timer.Tick += OnTick;
    }

    private static TextBlock CreateLabel(string text) => new()
    {
        Text = text,
        FontSize = 12,
        VerticalAlignment = Avalonia.Layout.VerticalAlignment.Center,
        TextTrimming = TextTrimming.CharacterEllipsis,
        RenderTransform = new TranslateTransform(0, 0),
    };

    protected override void OnAttachedToVisualTree(VisualTreeAttachmentEventArgs e)
    {
        base.OnAttachedToVisualTree(e);
        ApplyForeground();
        if (IsActive) _timer.Start();
    }

    protected override void OnDetachedFromVisualTree(VisualTreeAttachmentEventArgs e)
    {
        _timer.Stop();
        base.OnDetachedFromVisualTree(e);
    }

    protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
    {
        base.OnPropertyChanged(change);
        if (change.Property == IsActiveProperty)
        {
            if (IsActive)
            {
                _tipIndex = 0;
                _showingA = true;
                _slotA.Text = DefaultTips[0];
                _slotA.Opacity = 1;
                _slotA.RenderTransform = new TranslateTransform(0, 0);
                _slotB.Opacity = 0;
                ApplyForeground();
                _timer.Start();
            }
            else
            {
                _timer.Stop();
            }
        }
    }

    private void ApplyForeground()
    {
        if (this.TryFindResource("TextSecondary", out var res) && res is IBrush brush)
        {
            _slotA.Foreground = brush;
            _slotB.Foreground = brush;
        }
    }

    private void OnTick(object? sender, EventArgs e)
    {
        if (!IsActive) return;
        ApplyForeground();
        _tipIndex = (_tipIndex + 1) % DefaultTips.Length;
        var outgoing = _showingA ? _slotA : _slotB;
        var incoming = _showingA ? _slotB : _slotA;
        _showingA = !_showingA;

        incoming.Text = DefaultTips[_tipIndex];
        incoming.RenderTransform = new TranslateTransform(0, -18);
        incoming.Opacity = 0;

        var outAnim = new Animation
        {
            Duration = TimeSpan.FromMilliseconds(360),
            Easing = new CubicEaseInOut(),
            FillMode = FillMode.Forward,
            Children =
            {
                new KeyFrame
                {
                    Cue = new Cue(0),
                    Setters = { new Setter(TranslateTransform.YProperty, 0.0), new Setter(OpacityProperty, 1.0) }
                },
                new KeyFrame
                {
                    Cue = new Cue(1),
                    Setters = { new Setter(TranslateTransform.YProperty, 18.0), new Setter(OpacityProperty, 0.0) }
                }
            }
        };

        var inAnim = new Animation
        {
            Duration = TimeSpan.FromMilliseconds(360),
            Easing = new CubicEaseInOut(),
            FillMode = FillMode.Forward,
            Children =
            {
                new KeyFrame
                {
                    Cue = new Cue(0),
                    Setters = { new Setter(TranslateTransform.YProperty, -18.0), new Setter(OpacityProperty, 0.0) }
                },
                new KeyFrame
                {
                    Cue = new Cue(1),
                    Setters = { new Setter(TranslateTransform.YProperty, 0.0), new Setter(OpacityProperty, 1.0) }
                }
            }
        };

        _ = outAnim.RunAsync(outgoing);
        _ = inAnim.RunAsync(incoming);
    }
}
