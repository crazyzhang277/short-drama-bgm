using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Media;
using Avalonia.Threading;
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
    private readonly DispatcherTimer _animTimer;
    private double[] _dialGlows = [];
    private double[] _segGlows = [];
    private double[] _segHoverGlows = [];
    private bool _animDirty;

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
        _animTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(16) };
        _animTimer.Tick += (_, _) => InvalidateVisual();
    }

    protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
    {
        base.OnPropertyChanged(change);
        if (change.Property == DetailProperty)
        {
            _dialGlows = [];
            _segGlows = [];
            _segHoverGlows = [];
        }
        if (change.Property == PlayheadSecondsProperty || change.Property == DetailProperty)
        {
            if (!_animTimer.IsEnabled) _animTimer.Start();
        }
    }

    protected override void OnDetachedFromVisualTree(VisualTreeAttachmentEventArgs e)
    {
        _animTimer.Stop();
        base.OnDetachedFromVisualTree(e);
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
            if (!_animTimer.IsEnabled) _animTimer.Start();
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
            if (!_animTimer.IsEnabled) _animTimer.Start();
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

        _animDirty = false;

        // 2. Dialogue blocks (smoothly animated rising gradient glow — zero harsh snap)
        var dialInactiveColor = Color.Parse(isDark ? "#334155" : "#CBD5E1");
        var dialActiveColor = Color.Parse(isDark ? "#3B82F6" : "#2563EB");
        if (_dialGlows.Length != Detail.Transcript.Count)
        {
            _dialGlows = new double[Detail.Transcript.Count];
            for (int i = 0; i < Detail.Transcript.Count; i++)
            {
                var ln = Detail.Transcript[i];
                _dialGlows[i] = (PlayheadSeconds >= ln.Start && PlayheadSeconds <= ln.End) ? 1.0 : 0.0;
            }
        }
        for (int i = 0; i < Detail.Transcript.Count; i++)
        {
            var line = Detail.Transcript[i];
            double target = (PlayheadSeconds >= line.Start && PlayheadSeconds <= line.End) ? 1.0 : 0.0;
            _dialGlows[i] = StepLerp(_dialGlows[i], target, target > _dialGlows[i] ? 0.24 : 0.14);
            double g = _dialGlows[i];

            double x1 = Math.Max(LabelWidth, TimeToX(line.Start, trackW));
            double x2 = Math.Min(LabelWidth + trackW, TimeToX(line.End, trackW));
            if (x2 <= x1 + 1) continue;

            var dRect = new Rect(x1, yDial + 5 - g * 1.2, Math.Max(2, x2 - x1), DialogueTrackH - 10 + g * 2.4);
            if (g > 0.02)
            {
                var haloBrush = new SolidColorBrush(dialActiveColor, g * (isDark ? 0.28 : 0.18));
                ctx.DrawRectangle(haloBrush, null, new RoundedRect(dRect.Inflate(2.5 + g * 1.5), 5.5));
            }
            var baseCol = LerpColor(dialInactiveColor, dialActiveColor, g);
            var topCol = LerpColor(dialInactiveColor, Color.Parse(isDark ? "#60A5FA" : "#3B82F6"), g);
            var grad = new LinearGradientBrush
            {
                StartPoint = new RelativePoint(0, 0, RelativeUnit.Relative),
                EndPoint = new RelativePoint(0, 1, RelativeUnit.Relative),
                GradientStops =
                {
                    new GradientStop(Color.FromArgb((byte)(isDark ? 215 + 40 * g : 190 + 65 * g), topCol.R, topCol.G, topCol.B), 0),
                    new GradientStop(Color.FromArgb((byte)(isDark ? 200 + 55 * g : 185 + 70 * g), baseCol.R, baseCol.G, baseCol.B), 1),
                }
            };
            ctx.DrawRectangle(grad, null, new RoundedRect(dRect, 4));
        }

        // 3. BGM mood segments (soft vertical gradient + smooth crossfade color bridges + rising playhead glow)
        if (_segGlows.Length != Detail.Timeline.Count)
        {
            _segGlows = new double[Detail.Timeline.Count];
            _segHoverGlows = new double[Detail.Timeline.Count];
            for (int i = 0; i < Detail.Timeline.Count; i++)
            {
                var sg = Detail.Timeline[i];
                bool on = PlayheadSeconds >= sg.Start && (PlayheadSeconds < sg.End || (i == Detail.Timeline.Count - 1 && PlayheadSeconds <= sg.End + 0.05));
                _segGlows[i] = on ? 1.0 : 0.0;
                _segHoverGlows[i] = i == _hoverSegmentIndex ? 1.0 : 0.0;
            }
        }
        var surfaceTint = Color.Parse(isDark ? "#1F2229" : "#FFFFFF");
        for (int i = 0; i < Detail.Timeline.Count; i++)
        {
            var seg = Detail.Timeline[i];
            double x1 = Math.Max(LabelWidth, TimeToX(seg.Start, trackW));
            double x2 = Math.Min(LabelWidth + trackW, TimeToX(seg.End, trackW));
            if (x2 <= x1 + 2) continue;

            var (bgCol, bdCol, fgCol) = MoodStyle.GetColors(seg.Mood, isDark);
            bool hovered = i == _hoverSegmentIndex;
            bool active = PlayheadSeconds >= seg.Start && (PlayheadSeconds < seg.End || (i == Detail.Timeline.Count - 1 && PlayheadSeconds <= seg.End + 0.05));
            _segGlows[i] = StepLerp(_segGlows[i], active ? 1.0 : 0.0, 0.16);
            _segHoverGlows[i] = StepLerp(_segHoverGlows[i], hovered ? 1.0 : 0.0, 0.22);
            double sgGlow = Math.Max(_segGlows[i], _segHoverGlows[i] * 0.65);

            var rect = new Rect(x1 + 1, yBgm + 4, Math.Max(4, x2 - x1 - 2), BgmTrackH - 8);
            var segTop = LerpColor(surfaceTint, bgCol, isDark ? 0.85 : 0.62 + 0.26 * sgGlow);
            var segBot = LerpColor(bgCol, bdCol, isDark ? 0.10 + 0.12 * sgGlow : 0.08 + 0.12 * sgGlow);
            var segFill = new LinearGradientBrush
            {
                StartPoint = new RelativePoint(0, 0, RelativeUnit.Relative),
                EndPoint = new RelativePoint(0, 1, RelativeUnit.Relative),
                GradientStops =
                {
                    new GradientStop(segTop, 0),
                    new GradientStop(segBot, 1),
                }
            };
            var borderColor = LerpColor(bdCol, Color.Parse(isDark ? "#60A5FA" : "#2563EB"), _segHoverGlows[i] * 0.85);
            var segPen = new Pen(new SolidColorBrush(borderColor, 0.65 + 0.35 * sgGlow), 1.0 + 0.7 * sgGlow);
            ctx.DrawRectangle(segFill, segPen, new RoundedRect(rect, 7));

            // Continuous playhead-locked bottom progress bar & rising sweep across all BGM blocks:
            // past blocks stay filled, current block tracks the exact playhead pixel X, future blocks stay empty.
            double playX = TimeToX(PlayheadSeconds, trackW);
            double sweepRight = Math.Clamp(playX, rect.X + 1, rect.Right - 1);
            if (active && sweepRight > rect.X + 3)
            {
                var sweepRect = new Rect(rect.X + 1, rect.Y + 1, sweepRight - (rect.X + 1), rect.Height - 2);
                var sweepGrad = new LinearGradientBrush
                {
                    StartPoint = new RelativePoint(0, 0, RelativeUnit.Relative),
                    EndPoint = new RelativePoint(1, 0, RelativeUnit.Relative),
                    GradientStops =
                    {
                        new GradientStop(Color.FromArgb(0, bdCol.R, bdCol.G, bdCol.B), 0),
                        new GradientStop(Color.FromArgb((byte)(isDark ? 36 : 28), bdCol.R, bdCol.G, bdCol.B), 0.78),
                        new GradientStop(Color.FromArgb((byte)(isDark ? 72 : 58), bdCol.R, bdCol.G, bdCol.B), 1),
                    }
                };
                ctx.DrawRectangle(sweepGrad, null, new RoundedRect(sweepRect, 6));
            }

            double barLeft = rect.X + 2;
            double barMaxRight = rect.Right - 2;
            double barRight = Math.Clamp(playX, barLeft, barMaxRight);
            if (barRight > barLeft + 1)
            {
                var barRect = new Rect(barLeft, rect.Bottom - 4.0, barRight - barLeft, 2.5);
                var barGrad = new LinearGradientBrush
                {
                    StartPoint = new RelativePoint(0, 0, RelativeUnit.Relative),
                    EndPoint = new RelativePoint(1, 0, RelativeUnit.Relative),
                    GradientStops =
                    {
                        new GradientStop(Color.FromArgb((byte)(active ? 150 : 120), bdCol.R, bdCol.G, bdCol.B), 0),
                        new GradientStop(Color.FromArgb((byte)(active ? 255 : 195), bdCol.R, bdCol.G, bdCol.B), 1),
                    }
                };
                ctx.DrawRectangle(barGrad, null, new RoundedRect(barRect, 1.25));
            }

            if (rect.Width > 38)
            {
                var fg = new SolidColorBrush(fgCol);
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

        // Smooth horizontal crossfade gradient bridge between adjacent BGM segments (softens hard edges!)
        for (int i = 0; i < Detail.Timeline.Count - 1; i++)
        {
            var leftSeg = Detail.Timeline[i];
            var rightSeg = Detail.Timeline[i + 1];
            double bx = TimeToX(rightSeg.Start, trackW);
            if (bx <= LabelWidth + 4 || bx >= LabelWidth + trackW - 4) continue;
            double halfSpan = Math.Min(18, Math.Min((bx - TimeToX(leftSeg.Start, trackW)) * 0.35, (TimeToX(rightSeg.End, trackW) - bx) * 0.35));
            if (halfSpan < 4) continue;
            var (_, lBd, _) = MoodStyle.GetColors(leftSeg.Mood, isDark);
            var (_, rBd, _) = MoodStyle.GetColors(rightSeg.Mood, isDark);
            var bridgeRect = new Rect(bx - halfSpan, yBgm + 5, halfSpan * 2, BgmTrackH - 10);
            var bridgeGrad = new LinearGradientBrush
            {
                StartPoint = new RelativePoint(0, 0, RelativeUnit.Relative),
                EndPoint = new RelativePoint(1, 0, RelativeUnit.Relative),
                GradientStops =
                {
                    new GradientStop(Color.FromArgb(0, lBd.R, lBd.G, lBd.B), 0),
                    new GradientStop(Color.FromArgb((byte)(isDark ? 68 : 54), lBd.R, lBd.G, lBd.B), 0.42),
                    new GradientStop(Color.FromArgb((byte)(isDark ? 68 : 54), rBd.R, rBd.G, rBd.B), 0.58),
                    new GradientStop(Color.FromArgb(0, rBd.R, rBd.G, rBd.B), 1),
                }
            };
            ctx.DrawRectangle(bridgeGrad, null, bridgeRect);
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

        // 5. Scene cut markers — strictly from original-drama visual transitions (NOT music segment switches)
        var cutColor = Color.Parse(isDark ? "#F87171" : "#DC2626");
        var cutFg = new SolidColorBrush(cutColor);
        var cutTagBg = new SolidColorBrush(Color.Parse(isDark ? "#17191E" : "#F9FAFB"), 0.92);
        var cutTimes = new List<double>();
        if (Detail.Analysis?.SceneCandidates is { Count: > 0 } sceneCands)
        {
            foreach (var cand in sceneCands)
            {
                if (!cand.IsDramaSceneTransition) continue;
                if (cand.Time <= 0.2 || cand.Time >= Detail.Duration - 0.2) continue;
                cutTimes.Add(cand.Time);
            }
            cutTimes.Sort();
            // Deduplicate transitions closer than 1.0s
            for (int i = cutTimes.Count - 1; i > 0; i--)
            {
                if (cutTimes[i] - cutTimes[i - 1] < 1.0) cutTimes.RemoveAt(i);
            }
        }
        double lastTagRight = double.NegativeInfinity;
        foreach (var ctSec in cutTimes)
        {
            double cx = TimeToX(ctSec, trackW);
            if (cx < LabelWidth || cx > LabelWidth + trackW) continue;
            double dist = (PlayheadSeconds - ctSec) / 0.55;
            double hitGlow = Math.Exp(-(dist * dist));
            if (hitGlow > 0.03)
            {
                ctx.DrawLine(new Pen(new SolidColorBrush(cutColor, 0.42 * hitGlow), 3 + 4 * hitGlow),
                    new Point(cx, yDial - 12), new Point(cx, yDuck + DuckTrackH));
            }
            ctx.DrawLine(new Pen(new SolidColorBrush(LerpColor(Color.Parse(isDark ? "#B91C1C" : "#F87171"), cutColor, hitGlow)), 1.4 + 0.5 * hitGlow, DashStyle.Dash),
                new Point(cx, yDial - 12), new Point(cx, yDuck + DuckTrackH));

            var tagFt = new FormattedText("换场", CultureInfo.InvariantCulture, FlowDirection.LeftToRight, monoTypeface, 9.5, cutFg);
            var tagRect = new Rect(cx + 3, yDial - 13, tagFt.Width + 6, tagFt.Height);
            if (tagRect.Right <= LabelWidth + trackW && tagRect.Left >= lastTagRight + 3)
            {
                ctx.DrawRectangle(cutTagBg, null, new RoundedRect(tagRect, 3));
                ctx.DrawText(tagFt, new Point(cx + 6, yDial - 13));
                lastTagRight = tagRect.Right;
            }
        }

        if (!_animDirty && _animTimer.IsEnabled)
        {
            _animTimer.Stop();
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

    private double StepLerp(double current, double target, double factor)
    {
        double next = current + (target - current) * factor;
        if (Math.Abs(next - target) < 0.008) return target;
        _animDirty = true;
        return next;
    }

    private static Color LerpColor(Color a, Color b, double t)
    {
        t = Math.Clamp(t, 0, 1);
        return Color.FromArgb(
            (byte)(a.A + (b.A - a.A) * t),
            (byte)(a.R + (b.R - a.R) * t),
            (byte)(a.G + (b.G - a.G) * t),
            (byte)(a.B + (b.B - a.B) * t));
    }

    private static string FormatSec(double sec)
    {
        var ts = TimeSpan.FromSeconds(Math.Max(0, sec));
        return ts.TotalHours >= 1 ? ts.ToString(@"hh\:mm\:ss") : ts.ToString(@"mm\:ss");
    }
}
