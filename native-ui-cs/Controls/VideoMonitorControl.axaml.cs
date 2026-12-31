using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using Avalonia;
using Avalonia.Animation;
using Avalonia.Animation.Easings;
using Avalonia.Controls;
using Avalonia.Controls.Primitives;
using Avalonia.Input;
using Avalonia.Interactivity;
using Avalonia.Media;
using Avalonia.Media.Imaging;
using Avalonia.Platform;
using Avalonia.Styling;
using Avalonia.Threading;
using BgmStudio.Services;
using LibVLCSharp.Shared;

namespace BgmStudio.Controls;

public partial class VideoMonitorControl : UserControl
{
    public static readonly StyledProperty<string?> SourcePathProperty =
        AvaloniaProperty.Register<VideoMonitorControl, string?>(nameof(SourcePath));

    public static readonly StyledProperty<MediaService?> MediaServiceProperty =
        AvaloniaProperty.Register<VideoMonitorControl, MediaService?>(nameof(MediaService));

    public static readonly StyledProperty<string?> SceneTagProperty =
        AvaloniaProperty.Register<VideoMonitorControl, string?>(nameof(SceneTag));

    public string? SourcePath
    {
        get => GetValue(SourcePathProperty);
        set => SetValue(SourcePathProperty, value);
    }

    public MediaService? MediaService
    {
        get => GetValue(MediaServiceProperty);
        set => SetValue(MediaServiceProperty, value);
    }

    public string? SceneTag
    {
        get => GetValue(SceneTagProperty);
        set => SetValue(SceneTagProperty, value);
    }

    public event Action<double>? TimeChanged;
    public event Action<bool>? PlayingStateChanged;

    private MediaPlayer? _player;
    private Media? _currentMedia;
    private WriteableBitmap? _bitmap;
    private IntPtr _bufferPtr = IntPtr.Zero;
    private int _videoW;
    private int _videoH;
    private uint _pitch;
    private readonly object _frameLock = new();
    private volatile bool _frameDirty;
    private bool _isPlaying;
    private bool _mediaLoaded;
    private bool _isMuted;
    private bool _isScrubbing;
    private bool _suppressSlider;
    private double _durationSec;
    private double _smoothSec;
    private double _anchorVlcSec;
    private double _lastTickWallSec;
    private long _lastVlcMs = -1;
    private int _lastFormattedCurSec = -1;
    private int _lastFormattedTotSec = -1;
    private long _lastSeekTickMs;
    private long _seekGuardUntilMs;
    private readonly DispatcherTimer _uiTimer;

    private static double NowWallSec() => Stopwatch.GetTimestamp() / (double)Stopwatch.Frequency;

    // Keep delegates rooted so GC never collects native callbacks
    private MediaPlayer.LibVLCVideoFormatCb? _formatCb;
    private MediaPlayer.LibVLCVideoLockCb? _lockCb;
    private MediaPlayer.LibVLCVideoUnlockCb? _unlockCb;
    private MediaPlayer.LibVLCVideoDisplayCb? _displayCb;

    public VideoMonitorControl()
    {
        InitializeComponent();
        // Tunnel events ensure Slider's internal Track/Thumb never swallow press/release notifications.
        ScrubSlider.AddHandler(PointerPressedEvent, OnScrubPressed, RoutingStrategies.Tunnel);
        ScrubSlider.AddHandler(PointerReleasedEvent, OnScrubReleased, RoutingStrategies.Tunnel);
        ScrubSlider.PointerCaptureLost += OnScrubCaptureLost;

        _uiTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(16) };
        _uiTimer.Tick += OnUiTick;
        _lastTickWallSec = NowWallSec();
    }

    protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
    {
        base.OnPropertyChanged(change);
        if (change.Property == SourcePathProperty || change.Property == MediaServiceProperty)
        {
            LoadSource(SourcePath);
        }
        else if (change.Property == SceneTagProperty)
        {
            var tag = SceneTag ?? "";
            var changed = !string.Equals(SceneTagText.Text, tag, StringComparison.Ordinal);
            SceneTagText.Text = tag;
            var visible = !string.IsNullOrWhiteSpace(tag) && !PlaceholderPanel.IsVisible;
            SceneTagBorder.IsVisible = visible;
            if (visible && changed)
            {
                SceneTagBorder.RenderTransformOrigin = RelativePoint.Center;
                SceneTagBorder.RenderTransform = new ScaleTransform(1, 1);
                var pop = new Animation
                {
                    Duration = TimeSpan.FromMilliseconds(260),
                    Easing = new BackEaseOut(),
                    Children =
                    {
                        new KeyFrame { Cue = new Cue(0.0), Setters = { new Setter(OpacityProperty, 0.35), new Setter(ScaleTransform.ScaleXProperty, 0.90), new Setter(ScaleTransform.ScaleYProperty, 0.90) } },
                        new KeyFrame { Cue = new Cue(1.0), Setters = { new Setter(OpacityProperty, 1.0), new Setter(ScaleTransform.ScaleXProperty, 1.0), new Setter(ScaleTransform.ScaleYProperty, 1.0) } },
                    }
                };
                _ = pop.RunAsync(SceneTagBorder);
            }
        }
    }

    protected override void OnDetachedFromVisualTree(VisualTreeAttachmentEventArgs e)
    {
        _uiTimer.Stop();
        ReleasePlayer();
        base.OnDetachedFromVisualTree(e);
    }

    public void SeekTo(double seconds)
    {
        if (string.IsNullOrWhiteSpace(SourcePath) || !File.Exists(SourcePath)) return;
        EnsureLoadedForPlayback();
        if (_player is null) return;
        var ms = (long)(Math.Max(0, seconds) * 1000.0);
        try
        {
            if (!_mediaLoaded)
            {
                PlaceholderPanel.IsVisible = false;
                _player.Play();
                _mediaLoaded = true;
                _uiTimer.Start();
                SetPlayingState(true);
            }
            _seekGuardUntilMs = Environment.TickCount64 + 220;
            ResetClock(seconds);
            if (_player.Length > 0)
            {
                _player.Time = Math.Clamp(ms, 0, _player.Length);
            }
            else if (_durationSec > 0)
            {
                _player.Position = (float)Math.Clamp(seconds / _durationSec, 0, 1);
            }
            UpdateTimecode(seconds, _durationSec);
            TimeChanged?.Invoke(seconds);
        }
        catch { /* ignore transient seek error */ }
    }

    public void TogglePlayPause()
    {
        if (string.IsNullOrWhiteSpace(SourcePath) || !File.Exists(SourcePath)) return;
        EnsureLoadedForPlayback();
        if (_player is null) return;

        try
        {
            if (_isPlaying || _player.IsPlaying)
            {
                _player.SetPause(true);
                SetPlayingState(false);
            }
            else
            {
                PlaceholderPanel.IsVisible = false;
                if (_player.State == VLCState.Paused)
                {
                    _player.SetPause(false);
                }
                else
                {
                    if (_player.State == VLCState.Ended) _player.Stop();
                    _player.Play();
                }
                _mediaLoaded = true;
                _player.Mute = _isMuted;
                _uiTimer.Start();
                SetPlayingState(true);
            }
        }
        catch { /* ignore */ }
    }

    public void StepSeconds(double delta)
    {
        if (_player is null) return;
        var current = Math.Max(0, _player.Time / 1000.0);
        SeekTo(Math.Clamp(current + delta, 0, Math.Max(0.1, _durationSec)));
    }

    private void LoadSource(string? path)
    {
        _uiTimer.Stop();
        ReleaseMediaOnly();
        _mediaLoaded = false;
        _durationSec = 0;
        _lastFormattedCurSec = -1;
        _lastFormattedTotSec = -1;
        ResetClock(0);
        SetPlayingState(false);
        UpdateTimecode(0, 0);
        lock (_frameLock)
        {
            _frameDirty = false;
            _bitmap?.Dispose();
            _bitmap = null;
        }
        FrameImage.Source = null;

        if (string.IsNullOrWhiteSpace(path) || !File.Exists(path))
        {
            PlaceholderPanel.IsVisible = true;
            PlaceholderText.Text = string.IsNullOrWhiteSpace(path) ? "选择剧集预览" : "成片未生成";
            return;
        }

        // Never auto-play on drop/switch; wait for explicit Play click or dialogue/timeline seek.
        PlaceholderPanel.IsVisible = true;
        SceneTagBorder.IsVisible = false;
        PlaceholderText.Text = $"已就绪 · 点击播放（{Path.GetFileName(path)}）";
    }

    private void EnsureLoadedForPlayback()
    {
        if (_currentMedia is not null && _player is not null) return;
        var path = SourcePath;
        if (string.IsNullOrWhiteSpace(path) || !File.Exists(path)) return;

        var vlc = MediaService?.EnsureLibVlc();
        if (vlc is null)
        {
            PlaceholderPanel.IsVisible = true;
            PlaceholderText.Text = "内置播放器不可用，可点击外部播放";
            return;
        }

        EnsurePlayer(vlc);
        if (_player is null) return;

        _currentMedia = new Media(vlc, new Uri(path));
        _player.Media = _currentMedia;
        _player.Mute = _isMuted;
    }

    private void EnsurePlayer(LibVLC vlc)
    {
        if (_player is not null) return;

        _player = new MediaPlayer(vlc);
        _formatCb = OnVideoFormat;
        _lockCb = OnVideoLock;
        _unlockCb = OnVideoUnlock;
        _displayCb = OnVideoDisplay;

        _player.SetVideoFormatCallbacks(_formatCb, null);
        _player.SetVideoCallbacks(_lockCb, _unlockCb, _displayCb);
        _player.Playing += (_, _) => Dispatcher.UIThread.Post(() => SetPlayingState(true));
        _player.Paused += (_, _) => Dispatcher.UIThread.Post(() => SetPlayingState(false));
        _player.Stopped += (_, _) => Dispatcher.UIThread.Post(() => SetPlayingState(false));
        _player.EndReached += (_, _) => Dispatcher.UIThread.Post(() =>
        {
            if (_durationSec > 0)
            {
                ResetClock(_durationSec);
                UpdateTimecode(_durationSec, _durationSec);
                TimeChanged?.Invoke(_durationSec);
            }
            SetPlayingState(false);
        });
    }

    private uint OnVideoFormat(ref IntPtr opaque, IntPtr chroma, ref uint width, ref uint height, ref uint pitches, ref uint lines)
    {
        // Request RV32 (BGRA8888) scaled down if > 960px on long edge for smooth 60fps UI blitting
        Marshal.Copy(new[] { (byte)'R', (byte)'V', (byte)'3', (byte)'2' }, 0, chroma, 4);

        uint w = Math.Max(16, width);
        uint h = Math.Max(16, height);
        const uint maxEdge = 960;
        if (w > maxEdge || h > maxEdge)
        {
            double scale = maxEdge / (double)Math.Max(w, h);
            w = Math.Max(16, (uint)(w * scale) & ~3u);
            h = Math.Max(16, (uint)(h * scale) & ~1u);
        }

        width = w;
        height = h;
        pitches = w * 4;
        lines = h;

        lock (_frameLock)
        {
            FreeNativeBuffer();
            _videoW = (int)w;
            _videoH = (int)h;
            _pitch = pitches;
            _bufferPtr = Marshal.AllocHGlobal((int)(pitches * h));
        }

        return 1;
    }

    private IntPtr OnVideoLock(IntPtr opaque, IntPtr planes)
    {
        lock (_frameLock)
        {
            if (_bufferPtr != IntPtr.Zero)
                Marshal.WriteIntPtr(planes, _bufferPtr);
            return _bufferPtr;
        }
    }

    private void OnVideoUnlock(IntPtr opaque, IntPtr picture, IntPtr planes) { }

    private void OnVideoDisplay(IntPtr opaque, IntPtr picture)
    {
        _frameDirty = true;
    }

    private void ResetClock(double sec)
    {
        _smoothSec = Math.Max(0, sec);
        _anchorVlcSec = _smoothSec;
        _lastVlcMs = -1;
        _lastTickWallSec = NowWallSec();
    }

    /// <summary>
    /// Advances a monotonic 60fps display playhead anchored to LibVLC's coarse (~250ms) clock ticks,
    /// eliminating staircase jumping while preventing runaway on stalls or backward micro-jitter.
    /// </summary>
    public static double StepSmoothPlayhead(double currentSmooth, double anchorVlcSec, double dt, double durationSec, out bool snapped)
    {
        snapped = false;
        var maxSec = Math.Max(0, durationSec);
        var predicted = currentSmooth + Math.Clamp(dt, 0.0, 0.12);
        var diff = anchorVlcSec - predicted;

        double next;
        if (Math.Abs(diff) > 0.75)
        {
            // Real seek / loop jump
            next = anchorVlcSec;
            snapped = true;
        }
        else if (diff > 0)
        {
            // Smoothly catch up if VLC ticked slightly ahead
            next = predicted + diff * 0.25;
        }
        else if (predicted > anchorVlcSec + 0.32)
        {
            // Gentle brake if VLC is buffering/lagging; never jump backwards
            next = Math.Min(anchorVlcSec + 0.42, currentSmooth + Math.Clamp(dt, 0.0, 0.12) * 0.30);
            next = Math.Max(currentSmooth, next);
        }
        else
        {
            next = predicted;
        }

        return Math.Clamp(next, 0, maxSec);
    }

    private void OnUiTick(object? sender, EventArgs e)
    {
        if (_frameDirty)
        {
            _frameDirty = false;
            BlitLatestFrame();
        }

        var nowWall = NowWallSec();
        var dt = Math.Clamp(nowWall - _lastTickWallSec, 0.0, 0.12);
        _lastTickWallSec = nowWall;

        if (_player is not null && _player.Length > 0)
        {
            _durationSec = _player.Length / 1000.0;
            if (!_isScrubbing && Environment.TickCount64 >= _seekGuardUntilMs)
            {
                var vlcMs = _player.Time;
                if (_isPlaying && _player.IsPlaying)
                {
                    if (vlcMs >= 0 && vlcMs != _lastVlcMs)
                    {
                        _lastVlcMs = vlcMs;
                        _anchorVlcSec = vlcMs / 1000.0;
                        if (_smoothSec <= 0.001 && _anchorVlcSec > 0.001)
                            _smoothSec = _anchorVlcSec;
                    }

                    if (_lastVlcMs >= 0)
                    {
                        _smoothSec = StepSmoothPlayhead(_smoothSec, _anchorVlcSec, dt, _durationSec, out _);
                    }
                    else if (vlcMs >= 0)
                    {
                        _smoothSec = Math.Clamp(vlcMs / 1000.0, 0, _durationSec);
                    }
                }
                else if (vlcMs >= 0)
                {
                    var raw = Math.Clamp(vlcMs / 1000.0, 0, _durationSec);
                    if (Math.Abs(raw - _smoothSec) > 0.35)
                        _smoothSec = raw;
                }

                UpdateTimecode(_smoothSec, _durationSec);
                TimeChanged?.Invoke(_smoothSec);
            }
        }
    }

    private unsafe void BlitLatestFrame()
    {
        lock (_frameLock)
        {
            if (_bufferPtr == IntPtr.Zero || _videoW <= 0 || _videoH <= 0) return;

            if (_bitmap is null || _bitmap.PixelSize.Width != _videoW || _bitmap.PixelSize.Height != _videoH)
            {
                _bitmap?.Dispose();
                _bitmap = new WriteableBitmap(
                    new PixelSize(_videoW, _videoH),
                    new Vector(96, 96),
                    PixelFormat.Bgra8888,
                    AlphaFormat.Opaque);
            }

            if (!ReferenceEquals(FrameImage.Source, _bitmap))
            {
                FrameImage.Source = _bitmap;
            }

            using var fb = _bitmap.Lock();
            var bytes = (long)_pitch * _videoH;
            Buffer.MemoryCopy((void*)_bufferPtr, (void*)fb.Address, bytes, bytes);
        }
        FrameImage.InvalidateVisual();
    }

    private void UpdateTimecode(double cur, double total)
    {
        var curInt = (int)Math.Max(0, cur);
        var totInt = (int)Math.Max(0, total);
        if (curInt != _lastFormattedCurSec || totInt != _lastFormattedTotSec)
        {
            _lastFormattedCurSec = curInt;
            _lastFormattedTotSec = totInt;
            TimecodeText.Text = $"{Fmt(cur)} / {Fmt(total)}";
        }
        bool hasMedia = total > 0.05 && !string.IsNullOrWhiteSpace(SourcePath);
        ScrubSlider.IsEnabled = hasMedia;
        if (!_isScrubbing)
        {
            _suppressSlider = true;
            ScrubSlider.Maximum = Math.Max(1, total);
            ScrubSlider.Value = hasMedia ? Math.Clamp(cur, 0, total) : 0;
            _suppressSlider = false;
        }
    }

    private void SetPlayingState(bool playing)
    {
        _isPlaying = playing;
        _lastTickWallSec = NowWallSec();
        if (this.TryFindResource(playing ? "IconPause" : "IconPlay", out var res) && res is Geometry g)
        {
            PlayPauseIcon.Data = g;
        }
        SceneTagBorder.IsVisible = !string.IsNullOrWhiteSpace(SceneTag) && !PlaceholderPanel.IsVisible;
        PlayingStateChanged?.Invoke(playing);
    }

    private void OnPlayPauseClick(object? sender, RoutedEventArgs e) => TogglePlayPause();
    private void OnSurfacePointerPressed(object? sender, PointerPressedEventArgs e) => TogglePlayPause();

    private void OnScrubPressed(object? sender, PointerPressedEventArgs e)
    {
        if (!ScrubSlider.IsEnabled || _durationSec <= 0.05) return;
        _isScrubbing = true;
        // Support clicking anywhere on the track to jump immediately
        if (ScrubSlider.Bounds.Width > 0)
        {
            var pos = e.GetPosition(ScrubSlider);
            var ratio = Math.Clamp(pos.X / ScrubSlider.Bounds.Width, 0.0, 1.0);
            var targetSec = ratio * _durationSec;
            _suppressSlider = true;
            ScrubSlider.Value = targetSec;
            _suppressSlider = false;
            TimecodeText.Text = $"{Fmt(targetSec)} / {Fmt(_durationSec)}";
            SeekTo(targetSec);
            _lastSeekTickMs = Environment.TickCount64;
        }
    }

    private void OnScrubReleased(object? sender, PointerReleasedEventArgs e)
    {
        if (!_isScrubbing) return;
        _isScrubbing = false;
        if (_durationSec > 0.05)
        {
            SeekTo(ScrubSlider.Value);
        }
    }

    private void OnScrubCaptureLost(object? sender, PointerCaptureLostEventArgs e)
    {
        if (!_isScrubbing) return;
        _isScrubbing = false;
        if (_durationSec > 0.05)
        {
            SeekTo(ScrubSlider.Value);
        }
    }

    private void OnScrubValueChanged(object? sender, RangeBaseValueChangedEventArgs e)
    {
        if (_suppressSlider || !_isScrubbing || _durationSec <= 0.05) return;
        var targetSec = Math.Clamp(e.NewValue, 0, _durationSec);
        TimecodeText.Text = $"{Fmt(targetSec)} / {Fmt(_durationSec)}";
        var now = Environment.TickCount64;
        if (now - _lastSeekTickMs >= 50)
        {
            _lastSeekTickMs = now;
            SeekTo(targetSec);
        }
    }

    private void OnMuteClick(object? sender, RoutedEventArgs e)
    {
        _isMuted = !_isMuted;
        if (_player is not null) _player.Mute = _isMuted;
        if (this.TryFindResource(_isMuted ? "IconVolumeMute" : "IconVolume", out var res) && res is Geometry g)
        {
            MuteIcon.Data = g;
        }
    }

    private void OnOpenExternalClick(object? sender, RoutedEventArgs e)
    {
        if (string.IsNullOrWhiteSpace(SourcePath) || !File.Exists(SourcePath)) return;
        try
        {
            Process.Start(new ProcessStartInfo(SourcePath) { UseShellExecute = true });
        }
        catch { /* ignore */ }
    }

    private void ReleaseMediaOnly()
    {
        try
        {
            if (_player is not null)
            {
                _player.Stop();
                _player.Media = null;
            }
        }
        catch { }
        try { _currentMedia?.Dispose(); } catch { }
        _currentMedia = null;
    }

    private void ReleasePlayer()
    {
        ReleaseMediaOnly();
        try { _player?.Dispose(); } catch { }
        _player = null;
        lock (_frameLock)
        {
            FreeNativeBuffer();
        }
        _bitmap?.Dispose();
        _bitmap = null;
    }

    private void FreeNativeBuffer()
    {
        if (_bufferPtr != IntPtr.Zero)
        {
            Marshal.FreeHGlobal(_bufferPtr);
            _bufferPtr = IntPtr.Zero;
        }
    }

    private static string Fmt(double s)
    {
        var ts = TimeSpan.FromSeconds(Math.Max(0, s));
        return ts.TotalHours >= 1 ? ts.ToString(@"hh\:mm\:ss") : ts.ToString(@"mm\:ss");
    }
}
