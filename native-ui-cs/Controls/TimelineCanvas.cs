using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Media;
using BgmStudio.Models;

namespace BgmStudio.Controls;

/// <summary>
/// Hardware-accelerated custom Skia multi-track timeline for short-drama BGM review.
/// Renders ruler, dialogue voice activity, mood-coded BGM blocks, ducking notches, freeze tail,
/// and a smooth draggable 2px precision playhead.
/// </summary>
public sealed class TimelineCanvas : Control
{
    public static readonly StyledProperty<EpisodeDetailResult?> DetailProperty =
        AvaloniaProperty.Register<TimelineCanvas, EpisodeDetailResult?>(nameof(Detail));

    public static readonly StyledProperty<double> PlayheadSecondsProperty =
        AvaloniaProperty.Register<TimelineCanvas, double>(nameof(PlayheadSeconds));

    public static readonly StyledProperty<double> ZoomProperty =
        AvaloniaProperty.Register<TimelineCanvas, double>(nameof(Zoom), 1.0);

    public EpisodeDetailResult? Detail
    {
        get => GetValue(DetailProperty);
        set => SetValue(DetailProperty, value);
    }

    public double PlayheadSeconds
    {
        get => GetValue(PlayheadSecondsProperty);
        set => SetValue(PlayheadSecondsProperty, value);
    }

    public double Zoom
    {
        get => GetValue(ZoomProperty);
        set => SetValue(ZoomProperty, Math.Clamp(value, 1.0, 6.0));
    }

    public event Action<double>? SeekRequested;

    private bool _dragging;
    private int _hoverSegmentIndex = -1;
    private double _scrollOffsetSec;

    private const double LabelWidth = 68;
    private const double RulerHeight = 28;
    private const double TrackGap = 10;
    private const double DialogueTrackH = 30;
    private const double BgmTrackH = 66;
    private const double DuckTrackH = 24;

    static TimelineCanvas()
    {
        AffectsRender<TimelineCanvas>(DetailProperty, PlayheadSecondsProperty, ZoomProperty);
    }

    public TimelineCanvas()
    {
        MinHeight = 166;
        ClipToBounds = true;
        Cursor = new Cursor(StandardCursorType.Hand);
    }

    private bool HasTimelineData => Detail is not null && Detail.Duration > 0 && (Detail.Timeline.Count > 0 || Detail.Transcript.Count > 0);
    private double TotalDuration => Math.Max(1.0, Detail?.Duration ?? 60.0);
    private double VisibleDuration => TotalDuration / Math.Clamp(Zoom, 1.0, 6.0);

    private double TimeToX(double sec, double trackWidth)
    {
        var rel = (sec - _scrollOffsetSec) / VisibleDuration;
        return LabelWidth + rel * trackWidth;
    }

    private double XToTime(double x, double trackWidth)
    {
        var rel = Math.Clamp((x - LabelWidth) / Math.Max(1, trackWidth), 0, 1);
        return Math.Clamp(_scrollOffsetSec + rel * VisibleDuration, 0, TotalDuration);
    }

    protected override void OnPointerPressed(PointerPressedEventArgs e)
    {
        base.OnPointerPressed(e);
        if (!HasTimelineData) return;
        var pos = e.GetPosition(this);
        if (pos.X < LabelWidth) return;
        _dragging = true;
        e.Pointer.Capture(this);
        var sec = XToTime(pos.X, Bounds.Width - LabelWidth - 12);
        PlayheadSeconds = sec;
        SeekRequested?.Invoke(sec);
    }

    protected override void OnPointerMoved(PointerEventArgs e)
    {
        base.OnPointerMoved(e);
        if (!HasTimelineData) return;
        var pos = e.GetPosition(this);
        var trackW = Bounds.Width - LabelWidth - 12;

        if (_dragging)
        {
            var sec = XToTime(pos.X, trackW);
            PlayheadSeconds = sec;
            SeekRequested?.Invoke(sec);
            return;
        }

        var hovered = -1;
        var detail = Detail;
        if (detail is null) return;
        var bgmTop = RulerHeight + DialogueTrackH + TrackGap + 8;
        if (pos.Y >= bgmTop && pos.Y <= bgmTop + BgmTrackH && pos.X >= LabelWidth)
        {
            var t = XToTime(pos.X, trackW);
            for (int i = 0; i < detail.Timeline.Count; i++)
            {
                var seg = detail.Timeline[i];
                if (t >= seg.Start && t <= seg.End) { hovered = i; break; }
            }
        }
        if (hovered != _hoverSegmentIndex)
        {
            _hoverSegmentIndex = hovered;
            InvalidateVisual();
        }
    }

    protected override void OnPointerReleased(PointerReleasedEventArgs e)
    {
        base.OnPointerReleased(e);
        if (_dragging)
        {
            _dragging = false;
            e.Pointer.Capture(null);
        }
    }

    protected override void OnPointerExited(PointerEventArgs e)
    {
        base.OnPointerExited(e);
        if (_hoverSegmentIndex != -1)
        {
            _hoverSegmentIndex = -1;
            InvalidateVisual();
        }
    }

    protected override void OnPointerWheelChanged(PointerWheelEventArgs e)
    {
        base.OnPointerWheelChanged(e);
        if (!HasTimelineData) return;
        var nextZoom = Math.Clamp(Zoom + (e.Delta.Y > 0 ? 0.35 : -0.35), 1.0, 6.0);
        if (Math.Abs(nextZoom - Zoom) > 0.01)
        {
            var center = PlayheadSeconds;
            Zoom = nextZoom;
            var vis = TotalDuration / Zoom;
            _scrollOffsetSec = Math.Clamp(center - vis / 2.0, 0, Math.Max(0, TotalDuration - vis));
            InvalidateVisual();
            e.Handled = true;
        }
    }

    public override void Render(DrawingContext ctx)
    {
        base.Render(ctx);
        var w = Bounds.Width;
        var h = Bounds.Height;
        if (w < 120 || h < 100) return;

        var isDark = Application.Current?.ActualThemeVariant == Avalonia.Styling.ThemeVariant.Dark;
        var bgBrush = new SolidColorBrush(Color.Parse(isDark ? "#17191E" : "#F9FAFB"));
        var trackBg = new SolidColorBrush(Color.Parse(isDark ? "#1F2229" : "#FFFFFF"));
        var gridPen = new Pen(new SolidColorBrush(Color.Parse(isDark ? "#282C34" : "#E5E7EB")), 1);
        var textPrimary = new SolidColorBrush(Color.Parse(isDark ? "#F4F4F5" : "#111827"));
        var textMuted = new SolidColorBrush(Color.Parse(isDark ? "#71717A" : "#6B7280"));
        var accent = new SolidColorBrush(Color.Parse(isDark ? "#3B82F6" : "#2563EB"));

        ctx.DrawRectangle(bgBrush, gridPen, new RoundedRect(new Rect(0, 0, w, h), 10));

        var trackW = Math.Max(60, w - LabelWidth - 12);
        var monoTypeface = new Typeface("Cascadia Mono, Consolas, monospace");
        var uiTypeface = new Typeface("Microsoft YaHei UI, Inter, sans-serif", FontStyle.Normal, FontWeight.Medium);

        // Clamp scroll offset when duration changes
        var visDur = VisibleDuration;
        _scrollOffsetSec = Math.Clamp(_scrollOffsetSec, 0, Math.Max(0, TotalDuration - visDur));

        // 1. Ruler ticks
        double step = visDur switch
        {
            <= 20 => 2,
            <= 60 => 5,
            <= 150 => 10,
            <= 300 => 30,
            _ => 60
        };
        double firstTick = Math.Ceiling(_scrollOffsetSec / step) * step;
        for (double t = firstTick; t <= _scrollOffsetSec + visDur + 0.01; t += step)
        {
            double x = TimeToX(t, trackW);
            if (x < LabelWidth || x > w - 8) continue;
            ctx.DrawLine(gridPen, new Point(x, RulerHeight - 6), new Point(x, h - 8));
            var ft = new FormattedText(FormatSec(t), CultureInfo.InvariantCulture, FlowDirection.LeftToRight, monoTypeface, 10.5, textMuted);
            ctx.DrawText(ft, new Point(x + 3, 6));
        }

        // Track Y positions
        double yDial = RulerHeight + 6;
        double yBgm = yDial + DialogueTrackH + TrackGap;
        double yDuck = yBgm + BgmTrackH + TrackGap;

        // Track labels + backgrounds
        DrawTrackRow(ctx, "对白", yDial, DialogueTrackH, trackW, trackBg, gridPen, uiTypeface, textMuted);
        DrawTrackRow(ctx, "配乐", yBgm, BgmTrackH, trackW, trackBg, gridPen, uiTypeface, textMuted);
        DrawTrackRow(ctx, "避让", yDuck, DuckTrackH, trackW, trackBg, gridPen, uiTypeface, textMuted);

        if (Detail is null || Detail.Duration <= 0)
        {
            var emptyText = new FormattedText("选择已生成剧集查看多轨时间轴", CultureInfo.InvariantCulture, FlowDirection.LeftToRight, uiTypeface, 12.5, textMuted);
            ctx.DrawText(emptyText, new Point(LabelWidth + (trackW - emptyText.Width) / 2, yBgm + 18));
            return;
        }

        // 2. Dialogue blocks
        var dialBrush = new SolidColorBrush(Color.Parse(isDark ? "#334155" : "#CBD5E1"));
        var dialActiveBrush = new SolidColorBrush(Color.Parse(isDark ? "#3B82F6" : "#2563EB"));
        foreach (var line in Detail.Transcript)
        {
            double x1 = Math.Max(LabelWidth, TimeToX(line.Start, trackW));
            double x2 = Math.Min(LabelWidth + trackW, TimeToX(line.End, trackW));
            if (x2 <= x1 + 1) continue;
            bool active = PlayheadSeconds >= line.Start && PlayheadSeconds <= line.End;
            ctx.DrawRectangle(active ? dialActiveBrush : dialBrush, null,
                new RoundedRect(new Rect(x1, yDial + 5, Math.Max(2, x2 - x1), DialogueTrackH - 10), 3));
        }

        // 3. BGM mood segments + Ducking envelopes
        var duckBrush = new SolidColorBrush(Color.Parse(isDark ? "#60A5FA" : "#3B82F6"), 0.55);
        for (int i = 0; i < Detail.Timeline.Count; i++)
        {
            var seg = Detail.Timeline[i];
            double x1 = Math.Max(LabelWidth, TimeToX(seg.Start, trackW));
            double x2 = Math.Min(LabelWidth + trackW, TimeToX(seg.End, trackW));
            if (x2 <= x1 + 2) continue;

            var (fill, border, fg) = MoodPalette(seg.Mood, isDark);
            bool hovered = i == _hoverSegmentIndex;
            var rect = new Rect(x1 + 1, yBgm + 4, Math.Max(4, x2 - x1 - 2), BgmTrackH - 8);
            var segPen = new Pen(hovered ? accent : border, hovered ? 1.8 : 1);
            ctx.DrawRectangle(fill, segPen, new RoundedRect(rect, 7));

            if (rect.Width > 42)
            {
                var moodLabel = new FormattedText(ShortMood(seg.Mood), CultureInfo.InvariantCulture, FlowDirection.LeftToRight, uiTypeface, 11, fg)
                {
                    MaxTextWidth = rect.Width - 14,
                    MaxLineCount = 1,
                    Trimming = TextTrimming.CharacterEllipsis
                };
                ctx.DrawText(moodLabel, new Point(rect.X + 8, rect.Y + 7));

                var trackName = Path.GetFileNameWithoutExtension(seg.Track ?? "");
                if (!string.IsNullOrEmpty(trackName))
                {
                    var sub = new FormattedText(trackName, CultureInfo.InvariantCulture, FlowDirection.LeftToRight, uiTypeface, 10.5, textMuted)
                    {
                        MaxTextWidth = rect.Width - 14,
                        MaxLineCount = 1,
                        Trimming = TextTrimming.CharacterEllipsis
                    };
                    ctx.DrawText(sub, new Point(rect.X + 8, rect.Y + 24));
                }
            }

            // Ducking intervals in track 3
            if (seg.DuckSegments is not null)
            {
                foreach (var duck in seg.DuckSegments)
                {
                    if (duck.Count < 2) continue;
                    double dx1 = Math.Max(LabelWidth, TimeToX(duck[0], trackW));
                    double dx2 = Math.Min(LabelWidth + trackW, TimeToX(duck[1], trackW));
                    if (dx2 <= dx1 + 1) continue;
                    ctx.DrawRectangle(duckBrush, null,
                        new RoundedRect(new Rect(dx1, yDuck + 5, Math.Max(2, dx2 - dx1), DuckTrackH - 10), 2.5));
                }
            }
        }

        // 4. Freeze tail marker
        if (Detail.FreezeTailSeconds > 0 && Detail.Duration > Detail.FreezeTailSeconds)
        {
            double fx1 = Math.Max(LabelWidth, TimeToX(Detail.Duration - Detail.FreezeTailSeconds, trackW));
            double fx2 = LabelWidth + trackW;
            if (fx2 > fx1 + 2)
            {
                var freezeFill = new SolidColorBrush(Color.Parse("#D97706"), isDark ? 0.22 : 0.14);
                var freezePen = new Pen(new SolidColorBrush(Color.Parse("#D97706")), 1);
                ctx.DrawRectangle(freezeFill, freezePen, new RoundedRect(new Rect(fx1, yBgm + 4, fx2 - fx1, BgmTrackH - 8), 5));
            }
        }

        // 5. Scene cut ticks
        if (Detail.Analysis?.SceneCandidates is not null)
        {
            var cutPen = new Pen(new SolidColorBrush(Color.Parse("#F59E0B"), 0.8), 1.2, DashStyle.Dash);
            foreach (var cut in Detail.Analysis.SceneCandidates)
            {
                double cx = TimeToX(cut.Time, trackW);
                if (cx >= LabelWidth && cx <= LabelWidth + trackW)
                {
                    ctx.DrawLine(cutPen, new Point(cx, yBgm), new Point(cx, yBgm + BgmTrackH));
                }
            }
        }

        // 6. Precision glowing 2px playhead
        double px = TimeToX(PlayheadSeconds, trackW);
        if (px >= LabelWidth - 1 && px <= LabelWidth + trackW + 1)
        {
            var glowPen = new Pen(new SolidColorBrush(Color.Parse("#3B82F6"), 0.22), 6);
            var headPen = new Pen(accent, 2);
            ctx.DrawLine(glowPen, new Point(px, RulerHeight - 2), new Point(px, h - 6));
            ctx.DrawLine(headPen, new Point(px, RulerHeight - 2), new Point(px, h - 6));

            // Top diamond handle
            var geo = new StreamGeometry();
            using (var gc = geo.Open())
            {
                gc.BeginFigure(new Point(px - 5, RulerHeight - 9), true);
                gc.LineTo(new Point(px + 5, RulerHeight - 9));
                gc.LineTo(new Point(px, RulerHeight - 1));
                gc.EndFigure(true);
            }
            ctx.DrawGeometry(accent, null, geo);
        }
    }

    private static void DrawTrackRow(DrawingContext ctx, string label, double y, double height, double trackW,
        IBrush bg, IPen border, Typeface tf, IBrush labelBrush)
    {
        var ft = new FormattedText(label, CultureInfo.InvariantCulture, FlowDirection.LeftToRight, tf, 11.5, labelBrush);
        ctx.DrawText(ft, new Point(14, y + (height - ft.Height) / 2));
        ctx.DrawRectangle(bg, border, new RoundedRect(new Rect(LabelWidth, y, trackW, height), 7));
    }

    private static string ShortMood(string? mood)
    {
        if (string.IsNullOrWhiteSpace(mood)) return "配乐";
        var idx = mood.IndexOf('_');
        return idx > 0 && idx < mood.Length - 1 ? mood[(idx + 1)..] : mood;
    }

    private static (IBrush fill, IBrush border, IBrush fg) MoodPalette(string? mood, bool dark)
    {
        var key = (mood ?? "").ToLowerInvariant();
        (string lightBg, string lightBd, string lightFg, string darkBg, string darkBd, string darkFg) p = key switch
        {
            var s when s.Contains("tense") || s.Contains("紧张") || s.Contains("悬疑") || s.Contains("压迫")
                => ("#FEF3C7", "#FCD34D", "#92400E", "#3A2A12", "#B45309", "#FCD34D"),
            var s when s.Contains("angry") || s.Contains("愤怒") || s.Contains("冲突") || s.Contains("打脸") || s.Contains("爆发")
                => ("#FEE2E2", "#FCA5A5", "#991B1B", "#3B181C", "#B91C1C", "#FCA5A5"),
            var s when s.Contains("warm") || s.Contains("温情") || s.Contains("甜蜜") || s.Contains("浪漫") || s.Contains("治愈")
                => ("#FCE7F3", "#F9A8D4", "#9D174D", "#38192C", "#BE185D", "#F9A8D4"),
            var s when s.Contains("sad") || s.Contains("悲伤") || s.Contains("虐") || s.Contains("委屈")
                => ("#E0E7FF", "#A5B4FC", "#3730A3", "#1E2242", "#4338CA", "#A5B4FC"),
            var s when s.Contains("funny") || s.Contains("轻快") || s.Contains("搞笑") || s.Contains("日常")
                => ("#DCFCE7", "#86EFAC", "#166534", "#153224", "#15803D", "#86EFAC"),
            _ => ("#EFF6FF", "#BFDBFE", "#1E40AF", "#172554", "#2563EB", "#93C5FD"),
        };
        return dark
            ? (new SolidColorBrush(Color.Parse(p.darkBg)), new SolidColorBrush(Color.Parse(p.darkBd)), new SolidColorBrush(Color.Parse(p.darkFg)))
            : (new SolidColorBrush(Color.Parse(p.lightBg)), new SolidColorBrush(Color.Parse(p.lightBd)), new SolidColorBrush(Color.Parse(p.lightFg)));
    }

    private static string FormatSec(double sec)
    {
        var ts = TimeSpan.FromSeconds(Math.Max(0, sec));
        return ts.TotalHours >= 1 ? ts.ToString(@"hh\:mm\:ss") : ts.ToString(@"mm\:ss");
    }
}
