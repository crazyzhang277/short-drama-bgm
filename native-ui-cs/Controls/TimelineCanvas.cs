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

        // 2. Dialogue blocks (active block glows softly with cobalt halo)
        var dialBrush = new SolidColorBrush(Color.Parse(isDark ? "#334155" : "#CBD5E1"), isDark ? 0.8 : 0.72);
        var dialActiveBrush = new SolidColorBrush(Color.Parse(isDark ? "#3B82F6" : "#2563EB"));
        var dialHaloBrush = new SolidColorBrush(Color.Parse(isDark ? "#3B82F6" : "#2563EB"), isDark ? 0.24 : 0.16);
        foreach (var line in Detail.Transcript)
        {
            double x1 = Math.Max(LabelWidth, TimeToX(line.Start, trackW));
            double x2 = Math.Min(LabelWidth + trackW, TimeToX(line.End, trackW));
            if (x2 <= x1 + 1) continue;
            bool active = PlayheadSeconds >= line.Start && PlayheadSeconds <= line.End;
            var dRect = new Rect(x1, yDial + 5, Math.Max(2, x2 - x1), DialogueTrackH - 10);
            if (active)
            {
                ctx.DrawRectangle(dialHaloBrush, null, new RoundedRect(dRect.Inflate(3), 5));
            }
            ctx.DrawRectangle(active ? dialActiveBrush : dialBrush, null, new RoundedRect(dRect, 3.5));
        }

        // 3. BGM mood segments (website 6-color palette + clean names + active bottom progress)
        for (int i = 0; i < Detail.Timeline.Count; i++)
        {
            var seg = Detail.Timeline[i];
            double x1 = Math.Max(LabelWidth, TimeToX(seg.Start, trackW));
            double x2 = Math.Min(LabelWidth + trackW, TimeToX(seg.End, trackW));
            if (x2 <= x1 + 2) continue;

            var (bgCol, bdCol, fgCol) = MoodStyle.GetColors(seg.Mood, isDark);
            var fill = new SolidColorBrush(bgCol);
            var border = new SolidColorBrush(bdCol);
            var fg = new SolidColorBrush(fgCol);
            bool hovered = i == _hoverSegmentIndex;
            bool active = PlayheadSeconds >= seg.Start && (PlayheadSeconds < seg.End || (i == Detail.Timeline.Count - 1 && PlayheadSeconds <= seg.End + 0.05));
            var rect = new Rect(x1 + 1, yBgm + 4, Math.Max(4, x2 - x1 - 2), BgmTrackH - 8);
            var segPen = new Pen(hovered ? accent : border, active || hovered ? 1.6 : 1);
            ctx.DrawRectangle(fill, segPen, new RoundedRect(rect, 6));

            if (active && seg.End > seg.Start)
            {
                double frac = Math.Clamp((PlayheadSeconds - seg.Start) / (seg.End - seg.Start), 0, 1);
                var barRect = new Rect(rect.X + 1, rect.Bottom - 3, Math.Max(0, (rect.Width - 2) * frac), 2.5);
                if (barRect.Width > 1)
                    ctx.DrawRectangle(border, null, new RoundedRect(barRect, 1.5));
            }

            if (rect.Width > 38)
            {
                var moodText = MoodStyle.ShortenMood(seg.Mood, compact: rect.Width < 135);
                var moodLabel = new FormattedText(moodText, CultureInfo.InvariantCulture, FlowDirection.LeftToRight, uiTypeface, 11.5, fg)
                {
                    MaxTextWidth = rect.Width - 14,
                    MaxLineCount = 1,
                    Trimming = TextTrimming.CharacterEllipsis
                };
                ctx.DrawText(moodLabel, new Point(rect.X + 8, rect.Y + 9));

                var trackName = MoodStyle.ShortenTrack(seg.Track);
                if (!string.IsNullOrEmpty(trackName) && rect.Width > 54)
                {
                    var sub = new FormattedText(trackName, CultureInfo.InvariantCulture, FlowDirection.LeftToRight, monoTypeface, 10, new SolidColorBrush(fgCol, 0.72))
                    {
                        MaxTextWidth = rect.Width - 14,
                        MaxLineCount = 1,
                        Trimming = TextTrimming.CharacterEllipsis
                    };
                    ctx.DrawText(sub, new Point(rect.X + 8, rect.Y + 28));
                }
            }
        }

        // 3b. Continuous trapezoidal ducking envelope curve (matches website showcase)
        var duckIntervals = CollectDuckIntervals(Detail);
        double hiY = yDuck + 5;
        double loY = yDuck + DuckTrackH - 5;
        double bottomY = yDuck + DuckTrackH - 1;
        double clipRight = LabelWidth + trackW;
        double viewStart = _scrollOffsetSec;
        double viewEnd = _scrollOffsetSec + visDur;

        var duckPts = new List<Point>();
        bool startsDucked = duckIntervals.Count > 0 && duckIntervals[0].start <= viewStart && duckIntervals[0].end > viewStart;
        duckPts.Add(new Point(LabelWidth, startsDucked ? loY : hiY));

        double rampSec = 0.6;
        for (int i = 0; i < duckIntervals.Count; i++)
        {
            var (ds, de) = duckIntervals[i];
            if (de <= viewStart || ds >= viewEnd) continue;

            double prevEnd = i > 0 ? duckIntervals[i - 1].end : double.NegativeInfinity;
            double nextStart = i + 1 < duckIntervals.Count ? duckIntervals[i + 1].start : double.PositiveInfinity;
            double rLeft = Math.Min(rampSec, Math.Max(0, (ds - prevEnd) * 0.48));
            double rRight = Math.Min(rampSec, Math.Max(0, (nextStart - de) * 0.48));
            if (ds <= viewStart) rLeft = 0;
            if (de >= viewEnd) rRight = 0;

            double prevX = duckPts[^1].X;
            double xRampStart = Math.Clamp(TimeToX(ds - rLeft, trackW), prevX, clipRight);
            double xDown = Math.Clamp(TimeToX(ds, trackW), xRampStart, clipRight);
            double xUp = Math.Clamp(TimeToX(de, trackW), xDown, clipRight);
            double xRampEnd = Math.Clamp(TimeToX(de + rRight, trackW), xUp, clipRight);

            if (ds > viewStart)
            {
                if (xRampStart > prevX) duckPts.Add(new Point(xRampStart, hiY));
                duckPts.Add(new Point(xDown, loY));
            }
            duckPts.Add(new Point(xUp, loY));
            if (de < viewEnd)
                duckPts.Add(new Point(xRampEnd, hiY));
        }

        if (duckPts[^1].X < clipRight)
        {
            duckPts.Add(new Point(clipRight, duckPts[^1].Y));
        }

        if (duckPts.Count >= 2)
        {
            var fillGeo = new StreamGeometry();
            using (var gc = fillGeo.Open())
            {
                gc.BeginFigure(new Point(duckPts[0].X, bottomY), true);
                foreach (var pt in duckPts) gc.LineTo(pt);
                gc.LineTo(new Point(duckPts[^1].X, bottomY));
                gc.EndFigure(true);
            }
            ctx.DrawGeometry(new SolidColorBrush(Color.Parse(isDark ? "#3B82F6" : "#2563EB"), isDark ? 0.16 : 0.10), null, fillGeo);

            var strokeGeo = new StreamGeometry();
            using (var gc = strokeGeo.Open())
            {
                gc.BeginFigure(duckPts[0], false);
                for (int i = 1; i < duckPts.Count; i++) gc.LineTo(duckPts[i]);
                gc.EndFigure(false);
            }
            ctx.DrawGeometry(null, new Pen(accent, 1.5, lineJoin: PenLineJoin.Round), strokeGeo);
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

        // 5. Scene cut markers — ONLY at actual BGM switch boundaries (clean, zero clutter)
        var cutColor = Color.Parse(isDark ? "#F87171" : "#DC2626");
        var cutPen = new Pen(new SolidColorBrush(Color.Parse(isDark ? "#B91C1C" : "#F87171")), 1.4, DashStyle.Dash);
        var cutGlowPen = new Pen(new SolidColorBrush(cutColor, 0.35), 5);
        var cutFg = new SolidColorBrush(cutColor);
        var cutTagBg = new SolidColorBrush(Color.Parse(isDark ? "#17191E" : "#F9FAFB"), 0.92);
        var cutTimes = new List<double>();
        for (int i = 1; i < Detail.Timeline.Count; i++)
        {
            cutTimes.Add(Detail.Timeline[i].Start);
        }
        foreach (var ctSec in cutTimes)
        {
            double cx = TimeToX(ctSec, trackW);
            if (cx < LabelWidth || cx > LabelWidth + trackW) continue;
            bool hit = Math.Abs(PlayheadSeconds - ctSec) <= 0.65;
            if (hit)
            {
                ctx.DrawLine(cutGlowPen, new Point(cx, yDial - 12), new Point(cx, yDuck + DuckTrackH));
            }
            ctx.DrawLine(hit ? new Pen(cutFg, 1.8, DashStyle.Dash) : cutPen,
                new Point(cx, yDial - 12), new Point(cx, yDuck + DuckTrackH));

            var tagFt = new FormattedText("换场", CultureInfo.InvariantCulture, FlowDirection.LeftToRight, monoTypeface, 9.5, cutFg);
            var tagRect = new Rect(cx + 3, yDial - 13, tagFt.Width + 6, tagFt.Height);
            if (tagRect.Right <= LabelWidth + trackW)
            {
                ctx.DrawRectangle(cutTagBg, null, new RoundedRect(tagRect, 3));
                ctx.DrawText(tagFt, new Point(cx + 6, yDial - 13));
            }
        }

        // 6. Precision glowing 2px playhead with crisp inverted triangle handle
        double px = TimeToX(PlayheadSeconds, trackW);
        if (px >= LabelWidth - 1 && px <= LabelWidth + trackW + 1)
        {
            var glowPen = new Pen(new SolidColorBrush(Color.Parse("#3B82F6"), 0.24), 7);
            var headPen = new Pen(accent, 2);
            ctx.DrawLine(glowPen, new Point(px, yDial - 4), new Point(px, yDuck + DuckTrackH + 2));
            ctx.DrawLine(headPen, new Point(px, yDial - 4), new Point(px, yDuck + DuckTrackH + 2));

            var geo = new StreamGeometry();
            using (var gc = geo.Open())
            {
                gc.BeginFigure(new Point(px - 5, yDial - 8), true);
                gc.LineTo(new Point(px + 5, yDial - 8));
                gc.LineTo(new Point(px, yDial - 1));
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

    private static List<(double start, double end)> CollectDuckIntervals(EpisodeDetailResult detail)
    {
        var raw = new List<(double start, double end)>();
        if (detail.Analysis?.Ducking?.Intervals is { Count: > 0 } analysisIntervals)
        {
            foreach (var pair in analysisIntervals)
            {
                if (pair.Count >= 2 && pair[1] > pair[0]) raw.Add((pair[0], pair[1]));
            }
        }
        else
        {
            foreach (var seg in detail.Timeline)
            {
                if (seg.DuckSegments is null) continue;
                foreach (var pair in seg.DuckSegments)
                {
                    if (pair.Count >= 2 && pair[1] > pair[0]) raw.Add((pair[0], pair[1]));
                }
            }
        }
        if (raw.Count == 0) return raw;
        raw.Sort((a, b) => a.start.CompareTo(b.start));
        var merged = new List<(double start, double end)> { raw[0] };
        for (int i = 1; i < raw.Count; i++)
        {
            var last = merged[^1];
            if (raw[i].start <= last.end + 0.35)
                merged[^1] = (last.start, Math.Max(last.end, raw[i].end));
            else
                merged.Add(raw[i]);
        }
        return merged;
    }

    private static string FormatSec(double sec)
    {
        var ts = TimeSpan.FromSeconds(Math.Max(0, sec));
        return ts.TotalHours >= 1 ? ts.ToString(@"hh\:mm\:ss") : ts.ToString(@"mm\:ss");
    }
}
