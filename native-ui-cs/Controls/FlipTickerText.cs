using System;
using Avalonia;
using Avalonia.Animation;
using Avalonia.Animation.Easings;
using Avalonia.Controls;
using Avalonia.Layout;
using Avalonia.Media;
using Avalonia.Styling;
using Avalonia.Threading;

namespace BgmStudio.Controls;

/// <summary>
/// Smooth vertical flip-down text ticker.
/// - When <see cref="Text"/> is bound/non-null: flips down whenever <see cref="Text"/> changes (for live stage labels).
/// - When <see cref="Text"/> is null: auto-rotates built-in tips while <see cref="IsActive"/> is true.
/// </summary>
public sealed class FlipTickerText : UserControl
{
    public static readonly StyledProperty<bool> IsActiveProperty =
        AvaloniaProperty.Register<FlipTickerText, bool>(nameof(IsActive));

    public static readonly StyledProperty<string?> TextProperty =
        AvaloniaProperty.Register<FlipTickerText, string?>(nameof(Text));

    public static readonly StyledProperty<string> ModeProperty =
        AvaloniaProperty.Register<FlipTickerText, string>(nameof(Mode), "export");

    public static readonly StyledProperty<bool> UsePrimaryForegroundProperty =
        AvaloniaProperty.Register<FlipTickerText, bool>(nameof(UsePrimaryForeground));

    public bool IsActive
    {
        get => GetValue(IsActiveProperty);
        set => SetValue(IsActiveProperty, value);
    }

    public string? Text
    {
        get => GetValue(TextProperty);
        set => SetValue(TextProperty, value);
    }

    public string Mode
    {
        get => GetValue(ModeProperty);
        set => SetValue(ModeProperty, value);
    }

    public bool UsePrimaryForeground
    {
        get => GetValue(UsePrimaryForegroundProperty);
        set => SetValue(UsePrimaryForegroundProperty, value);
    }

    private static readonly string[] ExportTips =
    [
        "全部在本地离线处理，不上传任何视频与台词",
        "首次提取后自动缓存，下次点击生成将瞬间完成",
        "正在过滤正反打镜头，定位真正需要换曲的转场点",
        "复制后直接粘贴到 DeepSeek / 豆包 / Kimi / Gemini 即可",
        "可随时点击右上角「停止」，已完成的集数会自动保留",
    ];

    private static readonly string[] BatchTips =
    [
        "正在按 AI 方案自动匹配曲库并合成成片",
        "全部在本地离线渲染，已完成的集数会自动保存",
        "点击右侧「查看队列」可直接下拉查看每集实时进度",
        "可随时点击「停止」，下次可继续处理未完成集数",
        "完成后切到左侧「时间轴」可逐段试听与精修",
    ];

    private readonly TextBlock _slotA;
    private readonly TextBlock _slotB;
    private readonly DispatcherTimer _timer;
    private int _tipIndex;
    private bool _showingA = true;
    private string _currentText = "";

    public FlipTickerText()
    {
        Height = 20;
        ClipToBounds = true;
        VerticalAlignment = VerticalAlignment.Center;

        _slotA = CreateLabel(ExportTips[0]);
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

    private string[] ActiveTips => string.Equals(Mode, "batch", StringComparison.OrdinalIgnoreCase)
        ? BatchTips
        : ExportTips;

    private bool IsSingleTextMode => Text is not null;

    private static TextBlock CreateLabel(string text) => new()
    {
        Text = text,
        FontSize = 12,
        VerticalAlignment = VerticalAlignment.Center,
        TextTrimming = TextTrimming.CharacterEllipsis,
        RenderTransform = new TranslateTransform(0, 0),
    };

    private void SyncTypography()
    {
        var size = FontSize > 0 ? FontSize : 12;
        _slotA.FontSize = size;
        _slotB.FontSize = size;
        _slotA.FontWeight = FontWeight;
        _slotB.FontWeight = FontWeight;
    }

    protected override void OnAttachedToVisualTree(VisualTreeAttachmentEventArgs e)
    {
        base.OnAttachedToVisualTree(e);
        SyncTypography();
        ApplyForeground();
        if (IsSingleTextMode)
        {
            _timer.Stop();
            SetImmediate(Text ?? "");
        }
        else if (IsActive)
        {
            SetImmediate(ActiveTips[0]);
            _timer.Start();
        }
    }

    protected override void OnDetachedFromVisualTree(VisualTreeAttachmentEventArgs e)
    {
        _timer.Stop();
        base.OnDetachedFromVisualTree(e);
    }

    protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
    {
        base.OnPropertyChanged(change);
        if (change.Property == FontSizeProperty || change.Property == FontWeightProperty)
        {
            SyncTypography();
        }
        else if (change.Property == UsePrimaryForegroundProperty)
        {
            ApplyForeground();
        }
        else if (change.Property == TextProperty)
        {
            _timer.Stop();
            var next = change.NewValue as string ?? "";
            if (string.IsNullOrEmpty(_currentText))
                SetImmediate(next);
            else if (!string.Equals(_currentText, next, StringComparison.Ordinal))
                FlipTo(next);
        }
        else if (change.Property == ModeProperty && !IsSingleTextMode && IsActive)
        {
            _tipIndex = 0;
            SetImmediate(ActiveTips[0]);
        }
        else if (change.Property == IsActiveProperty && !IsSingleTextMode)
        {
            if (IsActive)
            {
                _tipIndex = 0;
                ApplyForeground();
                SetImmediate(ActiveTips[0]);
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
        var key = UsePrimaryForeground ? "TextPrimary" : "TextSecondary";
        if (this.TryFindResource(key, out var res) && res is IBrush brush)
        {
            _slotA.Foreground = brush;
            _slotB.Foreground = brush;
        }
    }

    private void SetImmediate(string text)
    {
        _currentText = text;
        _showingA = true;
        _slotA.Text = text;
        _slotA.Opacity = 1;
        _slotA.RenderTransform = new TranslateTransform(0, 0);
        _slotB.Opacity = 0;
        ApplyForeground();
    }

    private void OnTick(object? sender, EventArgs e)
    {
        if (!IsActive || IsSingleTextMode) return;
        var tips = ActiveTips;
        _tipIndex = (_tipIndex + 1) % tips.Length;
        FlipTo(tips[_tipIndex]);
    }

    private void FlipTo(string nextText)
    {
        _currentText = nextText;
        ApplyForeground();
        SyncTypography();

        var outgoing = _showingA ? _slotA : _slotB;
        var incoming = _showingA ? _slotB : _slotA;
        _showingA = !_showingA;

        incoming.Text = nextText;
        incoming.RenderTransform = new TranslateTransform(0, -18);
        incoming.Opacity = 0;

        var outAnim = new Animation
        {
            Duration = TimeSpan.FromMilliseconds(340),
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
            Duration = TimeSpan.FromMilliseconds(340),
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
